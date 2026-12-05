import chalk from "chalk";
import type { Device } from "frida";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { bundleAgent, type BundleAgentOptions } from "./bundler.js";
import { collectTestSuitePaths } from "./collector.js";
import { resolveDevice, type DeviceSelector } from "./device.js";
import { exitCodeFor } from "./exit-code.js";
import { logger } from "./logger.js";
import type { RunSummary } from "./protocol.js";
import { printTestSuiteResult } from "./reporter/console.js";
import { writeRunSummaryJson } from "./reporter/json.js";
import { printSummary } from "./reporter/summary.js";
import { failedFileSummary, mergeRunSummaries } from "./run-summary.js";
import { TestRunner, type AgentRuntime, type TestRunnerOptions } from "./runner.js";
import { resolveTarget, type Target, type TargetDef } from "./target.js";
import { startWatchLoop } from "./watch.js";

const usage = `
  Usage: frida-test [options] <src_path>...

  Options:
    -D, --device <id>               Connect to device with the given ID
    -U, --usb                       Connect to USB device
    -R, --remote                    Connect to remote frida-server
    -H, --host <host>               Connect to remote frida-server on HOST
    --certificate <cert>            Speak TLS with HOST, expecting CERTIFICATE
    --origin <origin>               Connect to remote server with "Origin" header set to ORIGIN
    --token <token>                 Authenticate with HOST using TOKEN
    --keepalive-interval <interval> Set keepalive interval in seconds, or 0 to disable (defaults to -1)
    -f, --file <target>             Spawn FILE
    -F, --attach-frontmost          Attach to frontmost application
    -n, --attach-name <name>        Attach to NAME
    -N, --attach-identifier <id>    Attach to IDENTIFIER
    -p, --attach-pid <pid>          Attach to PID
    -o, --out <path>                Path of the output file for JSON reporter (default: disabled)
    -t, --timeout <s>               Abort the run after this many seconds (default: 600, 0 disables)
    -d, --delay <s>                 Start running the test suites after this many seconds (default: 0)
    --runtime <qjs|v8>              GumJS runtime to run the tests in (default: Frida's default, QuickJS)
    --isolate                       Run each test file in a freshly spawned target, killed afterwards (requires -f)
    --suspended                     Keep the spawned target suspended until a test calls fridaTest.resume() (requires -f)
    -k, --keep                      Keep the generated agent bundle in .frida-test-cache/
    --no-cache                      Skip the agent bundle cache and always recompile
    -w, --watch                     Re-run on changes to <src_path>... without re-spawning/re-attaching
    -v, --verbose                   Enable verbose logging
    -h, --help                      Show this help message

  Examples:
    frida-test -U -f org.owasp.mastestapp ./test -o ./testing/reports/out.json
    frida-test -H 192.168.1.10:27042 --token secret -p 4926 ./src/hooks.test.ts
`;

class CliError extends Error {}

/** Set when a run left a session that keeps the event loop alive (see `TestRunner.hasAbandonedSession`). */
let mustExitExplicitly = false;

function fail(message: string): never {
  throw new CliError(message);
}

function parseNonNegativeInt(value: unknown, name: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return n;
}

function parseKeepaliveInterval(value: unknown): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < -1) {
    throw new Error("keepalive-interval must be an integer >= -1");
  }
  return n;
}

async function runOnceAndReport(run: () => Promise<RunSummary>, timeout: number, outPath: string | undefined): Promise<void> {
  let timerId: ReturnType<typeof globalThis.setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    if (timeout > 0) {
      timerId = globalThis.setTimeout(() => {
        reject(new Error(`Test execution timed out after ${timeout} second(s)`));
      }, timeout * 1000);
    }
  });

  let runSummary;
  try {
    const testsPromise = run();
    testsPromise.catch(() => {});
    runSummary = await Promise.race([testsPromise, timeoutPromise]);
  } finally {
    if (timerId) globalThis.clearTimeout(timerId);
  }

  if (outPath) {
    await writeRunSummaryJson(runSummary, outPath);
  }

  printSummary(runSummary);

  process.exitCode = exitCodeFor(runSummary);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      // Device options
      device: { type: "string", short: "D" },
      usb: { type: "boolean", short: "U", default: false },
      remote: { type: "boolean", short: "R", default: false },
      host: { type: "string", short: "H" },
      certificate: { type: "string" },
      origin: { type: "string" },
      token: { type: "string" },
      "keepalive-interval": { type: "string" },

      // Target options
      file: { type: "string", short: "f" },
      "attach-frontmost": { type: "boolean", short: "F", default: false },
      "attach-name": { type: "string", short: "n" },
      "attach-identifier": { type: "string", short: "N" },
      "attach-pid": { type: "string", short: "p" },

      // Test runner options
      out: { type: "string", short: "o" },
      delay: { type: "string", short: "d", default: "0" },
      timeout: { type: "string", short: "t", default: "600" },
      keep: { type: "boolean", short: "k", default: false },
      "no-cache": { type: "boolean", default: false },
      runtime: { type: "string" },
      isolate: { type: "boolean", default: false },
      suspended: { type: "boolean", default: false },
      watch: { type: "boolean", short: "w", default: false },
      verbose: { type: "boolean", short: "v", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(usage);
    return;
  }

  logger.setVerbose(values.verbose);

  if (positionals.length === 0) {
    fail("Missing required argument <src_path>...");
  }

  const primaryDeviceFlags = [values.device !== undefined, values.usb, values.remote, values.host !== undefined].filter(Boolean).length;

  if (primaryDeviceFlags > 1) {
    fail("Cannot specify multiple primary device options (-D, -U, -R, -H)");
  }

  const hasRemoteParams =
    values.certificate !== undefined || values.origin !== undefined || values.token !== undefined || values["keepalive-interval"] !== undefined;

  if (hasRemoteParams && (values.device !== undefined || values.usb)) {
    fail("Remote connection options (--certificate, --origin, --token, --keepalive-interval) cannot be used with -D or -U");
  }

  let deviceSelector: DeviceSelector;
  if (values.device !== undefined) {
    deviceSelector = { id: values.device };
  } else if (values.usb) {
    deviceSelector = "usb";
  } else if (values.host !== undefined || hasRemoteParams) {
    const keepaliveInterval = values["keepalive-interval"] !== undefined ? parseKeepaliveInterval(values["keepalive-interval"]) : undefined;

    deviceSelector = {
      host: values.host ?? "127.0.0.1:27042",
      ...(values.certificate && { certificate: values.certificate }),
      ...(values.origin && { origin: values.origin }),
      ...(values.token && { token: values.token }),
      ...(keepaliveInterval !== undefined && { keepaliveInterval }),
    };
  } else if (values.remote) {
    deviceSelector = "remote";
  } else {
    deviceSelector = "local";
  }

  const targetFlags = [
    values.file !== undefined ? "file" : null,
    values["attach-frontmost"] ? "attach-frontmost" : null,
    values["attach-name"] !== undefined ? "attach-name" : null,
    values["attach-identifier"] !== undefined ? "attach-identifier" : null,
    values["attach-pid"] !== undefined ? "attach-pid" : null,
  ].filter(Boolean);

  if (targetFlags.length === 0) {
    fail("Must provide a target option: -f, -F, -n, -N, or -p");
  }

  if (targetFlags.length > 1) {
    fail("Must provide only one target option (-f, -F, -n, -N, or -p)");
  }

  let targetDef: TargetDef;
  if (values.file !== undefined) {
    targetDef = { file: values.file };
  } else if (values["attach-frontmost"]) {
    targetDef = { frontmost: true };
  } else if (values["attach-name"] !== undefined) {
    targetDef = { name: values["attach-name"] };
  } else if (values["attach-identifier"] !== undefined) {
    targetDef = { identifier: values["attach-identifier"] };
  } else {
    const parsedPid = parseNonNegativeInt(values["attach-pid"], "attach-pid");
    if (parsedPid === 0) fail("Invalid pid: must be greater than 0");
    targetDef = { pid: parsedPid };
  }

  const delay = parseNonNegativeInt(values.delay, "delay");
  const timeout = parseNonNegativeInt(values.timeout, "timeout");

  let runtime: AgentRuntime | undefined;
  if (values.runtime !== undefined) {
    if (values.runtime !== "qjs" && values.runtime !== "v8") fail(`Invalid runtime "${values.runtime}": must be qjs or v8`);
    runtime = values.runtime;
  }
  if (values.isolate && !("file" in targetDef)) fail("--isolate requires a target to spawn (-f)");
  if (values.suspended && !("file" in targetDef)) fail("--suspended requires a target to spawn (-f)");
  if (values.isolate && values.watch) fail("--isolate cannot be combined with --watch, which reuses one target process");

  const runnerOptions: TestRunnerOptions = { runtime, suspended: values.suspended };
  const bundleOptions: BundleAgentOptions = { keep: values.keep, noCache: values["no-cache"] };

  logger.info(`Collecting tests from ${positionals.join(", ")}...`);
  const testSuitePaths = await collectTestSuitePaths(positionals);

  if (values.isolate) {
    logger.info(`Resolving devices...`);
    const device = await resolveDevice(deviceSelector);
    const isolated = new IsolatedRun(device, targetDef, testSuitePaths, bundleOptions, runnerOptions, values.verbose, delay);
    try {
      await runOnceAndReport(() => isolated.run(), timeout, values.out);
    } finally {
      await isolated.dispose();
    }
    return;
  }

  logger.info(`Bundling testSuites with frida-test agent...`);
  const agentBundle = await bundleAgent(testSuitePaths, bundleOptions);

  logger.info(`Resolving devices...`);
  const device = await resolveDevice(deviceSelector);

  logger.info(`Resolving target...`);
  const target = await resolveTarget(device, targetDef);

  const runner = new TestRunner(device, target, agentBundle, values.verbose, runnerOptions);

  const runFirst = async (): Promise<void> => {
    logger.info(`Starting frida-test agent on the remote device...`);
    await runner.initialize();

    if (delay > 0) {
      logger.info(`Waiting ${delay} second(s) before starting tests...`);
      await sleep(delay * 1000);
    }

    await runOnceAndReport(() => runner.runTests(), timeout, values.out);
  };

  try {
    if (!values.watch) {
      await runFirst();
    } else {
      // In watch mode a failing first run (e.g. a suite that throws while loading) is reported and the
      // CLI keeps watching, so the next save can fix it.
      try {
        await runFirst();
      } catch (error) {
        logger.error(`Run failed: ${(error as Error).message}`);
        process.exitCode = 1;
      }

      if (runner.isTargetLost) {
        logger.error(
          "The target crashed or its agent thread is blocked, so it can't run another agent: not watching. Restart frida-test to continue.",
        );
        return;
      }

      await new Promise<void>((resolve) => {
        const onSigint = (): void => {
          process.off("SIGINT", onSigint);
          console.log(chalk.dim("\nStopping watch mode..."));
          loop.stop().then(resolve, resolve);
        };

        const loop = startWatchLoop({
          srcPaths: positionals,
          runner,
          bundleOptions,
          runAndReport: (r) => runOnceAndReport(() => r.runTests(), timeout, values.out),
          onTargetLost: () => {
            process.off("SIGINT", onSigint);
            resolve();
          },
        });
        process.on("SIGINT", onSigint);

        console.log(chalk.dim(`\nWatching ${positionals.join(", ")} for changes... (press Ctrl+C to stop)`));
      });
    }
  } finally {
    await runner.dispose();
    mustExitExplicitly ||= runner.hasAbandonedSession;
  }
}

/**
 * `--isolate`: runs each test file on its own, in a target spawned for it and killed after it, so that no state (hooks,
 * patches, globals, a crash or a blocked agent thread) carries over from one file to the next, and a file that fails to
 * load fails only itself.
 */
class IsolatedRun {
  private current?: { runner: TestRunner; target: Target };

  constructor(
    private readonly device: Device,
    private readonly targetDef: TargetDef,
    private readonly testSuitePaths: string[],
    private readonly bundleOptions: BundleAgentOptions,
    private readonly runnerOptions: TestRunnerOptions,
    private readonly verbose: boolean,
    private readonly delay: number,
  ) {}

  async run(): Promise<RunSummary> {
    const summaries: RunSummary[] = [];
    for (const suitePath of this.testSuitePaths) {
      const name = path.relative(process.cwd(), suitePath) || suitePath;
      const start = Date.now();
      try {
        logger.info(`Running ${name} in a fresh target process...`);
        const bundle = await bundleAgent([suitePath], this.bundleOptions);
        const target = await resolveTarget(this.device, this.targetDef);
        const runner = new TestRunner(this.device, target, bundle, this.verbose, this.runnerOptions);
        this.current = { runner, target };
        await runner.initialize();
        if (this.delay > 0) {
          logger.info(`Waiting ${this.delay} second(s) before starting tests...`);
          await sleep(this.delay * 1000);
        }
        summaries.push(await runner.runTests());
      } catch (error) {
        const summary = failedFileSummary(name, error, Date.now() - start);
        printTestSuiteResult(summary.testSuitesResults[0]);
        summaries.push(summary);
      } finally {
        await this.dispose();
      }
    }
    return mergeRunSummaries(summaries);
  }

  async dispose(): Promise<void> {
    const current = this.current;
    this.current = undefined;
    if (current === undefined) return;
    await current.runner.dispose();
    mustExitExplicitly ||= current.runner.hasAbandonedSession;
    try {
      await this.device.kill(current.target.pid);
    } catch {
      // already gone (crashed or exited)
    }
  }
}

main()
  .catch((error: unknown) => {
    if (error instanceof CliError) {
      logger.error(error.message);
      console.log(chalk.dim(usage));
    } else {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`Fatal error: ${msg}`);
    }
    process.exitCode = 1;
  })
  .finally(() => {
    if (mustExitExplicitly) {
      // Flush what's still queued for stdout/stderr (pipes are asynchronous on some platforms) before exiting.
      process.stdout.write("", () => process.stderr.write("", () => process.exit()));
    }
  });
