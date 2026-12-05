import chalk from "chalk";
import type { Device } from "frida";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { bundleAgent, type BundleAgentOptions } from "./bundler.js";
import { CliError, parseCliOptions } from "./cli-options.js";
import { collectTestSuitePaths } from "./collector.js";
import { resolveDevice } from "./device.js";
import { exitCodeFor } from "./exit-code.js";
import { logger } from "./logger.js";
import type { RunSummary } from "./protocol.js";
import { printTestSuiteResult } from "./reporter/console.js";
import { writeRunSummaryJson } from "./reporter/json.js";
import { printSummary } from "./reporter/summary.js";
import { failedFileSummary, mergeRunSummaries } from "./run-summary.js";
import { TestRunner, type TestRunnerOptions } from "./runner.js";
import { resolveTarget, type SpawnSettings, type Target, type TargetDef } from "./target.js";
import { startWatchLoop } from "./watch.js";

const usage = `
  Usage: frida-test [options] <src_path>...

  Device, target and session options work as in frida's CLI (frida-tools), including the environment variables
  FRIDA_DEVICE, FRIDA_HOST, FRIDA_CERTIFICATE, FRIDA_ORIGIN, FRIDA_TOKEN and FRIDA_DEVICE_OPTIONS.

  Device options (default: the local device):
    -D, --device <id>               Connect to device with the given ID
    -U, --usb                       Connect to USB device
    -R, --remote                    Connect to remote frida-server
    -H, --host <host>               Connect to remote frida-server on HOST
    --certificate <cert>            Speak TLS with HOST, expecting CERTIFICATE
    --origin <origin>               Connect to remote server with "Origin" header set to ORIGIN
    --token <token>                 Authenticate with HOST using TOKEN
    --keepalive-interval <interval> Set keepalive interval in seconds, or 0 to disable (defaults to -1)
    --device-option <option>        Override a backend-specific option, such as
                                    "control-endpoint=(string)localabstract:/my-frida-server" (types: string, bool, int)

  Target options:
    -f, --file <target>             Spawn FILE
    -F, --attach-frontmost          Attach to frontmost application
    -n, --attach-name <name>        Attach to NAME
    -N, --attach-identifier <id>    Attach to IDENTIFIER
    -p, --attach-pid <pid>          Attach to PID
    --stdio <inherit|pipe>          Stdio behavior when spawning (defaults to "inherit")
    --env <KEY=VALUE>               Set an environment variable when spawning (may be used multiple times)
    --aux <option>                  Set aux option when spawning, such as "uid=(int)42" (types: string, bool, int)
    --realm <native|emulated>       Realm to attach in
    --exceptor <full|handler-only|off>  Configure the exception handling mode
    --disable-unwind-broker         Disable the unwind broker
    --disable-exit-monitor          Disable the exit monitor
    --disable-thread-suspend-monitor  Disable the thread suspend monitor
    --linker-notifier-offset <offset> Add a linker notifier OFFSET (may be specified multiple times)
    --runtime <qjs|v8>              Script runtime to use (default: Frida's default, QuickJS)
    --pause                         Leave the spawned program paused until a test calls fridaTest.resume() (requires -f)
    --kill-on-exit                  Kill the spawned program when the run is over

  Test options:
    -o, --out <path>                Path of the output file for JSON reporter (default: disabled)
    -t, --timeout <s>               Abort the run after this many seconds, or 'inf' to run forever (default: 600)
    -d, --delay <s>                 Start running the test suites after this many seconds (default: 0)
    --isolate                       Run each test file in a freshly spawned target, killed afterwards (requires -f)
    -k, --keep                      Keep the generated agent bundle in .frida-test-cache/
    --no-cache                      Skip the agent bundle cache and always recompile
    -w, --watch                     Re-run on changes to <src_path>... without re-spawning/re-attaching
    -v, --verbose                   Enable verbose logging
    -h, --help                      Show this help message

  Examples:
    frida-test -U -f org.owasp.mastestapp ./test -o ./testing/reports/out.json
    frida-test -H 192.168.1.10:27042 --token secret -p 4926 ./src/hooks.test.ts
    FRIDA_DEVICE=emulator-5554 frida-test -f com.android.settings ./test
`;

/** Set when a run left a session that keeps the event loop alive (see `TestRunner.hasAbandonedSession`). */
let mustExitExplicitly = false;

async function runOnceAndReport(run: () => Promise<RunSummary>, timeout: number, outPath: string | undefined): Promise<void> {
  let timerId: ReturnType<typeof globalThis.setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    if (timeout > 0 && Number.isFinite(timeout)) {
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
  const options = parseCliOptions(process.argv.slice(2), process.env);

  if (options.help) {
    console.log(usage);
    return;
  }

  logger.setVerbose(options.verbose);

  const { srcPaths: positionals, target: targetDef, spawn, delay, timeout } = options;
  const runnerOptions: TestRunnerOptions = options.runner;
  const bundleOptions: BundleAgentOptions = options.bundle;

  logger.info(`Collecting tests from ${positionals.join(", ")}...`);
  const testSuitePaths = await collectTestSuitePaths(positionals);

  if (options.isolate) {
    logger.info(`Resolving devices...`);
    const device = await resolveDevice(options.device, options.deviceOptions);
    const stopForwarding = forwardSpawnedOutput(device, spawn);
    const isolated = new IsolatedRun(device, targetDef, spawn, testSuitePaths, bundleOptions, runnerOptions, options.verbose, delay);
    try {
      await runOnceAndReport(() => isolated.run(), timeout, options.out);
    } finally {
      await isolated.dispose();
      stopForwarding();
    }
    return;
  }

  logger.info(`Bundling testSuites with frida-test agent...`);
  const agentBundle = await bundleAgent(testSuitePaths, bundleOptions);

  logger.info(`Resolving devices...`);
  const device = await resolveDevice(options.device, options.deviceOptions);
  const stopForwarding = forwardSpawnedOutput(device, spawn);

  logger.info(`Resolving target...`);
  let target: Target;
  try {
    target = await resolveTarget(device, targetDef, spawn);
  } catch (error) {
    stopForwarding();
    throw error;
  }

  const runner = new TestRunner(device, target, agentBundle, options.verbose, runnerOptions);

  const runFirst = async (): Promise<void> => {
    logger.info(`Starting frida-test agent on the remote device...`);
    await runner.initialize();

    if (delay > 0) {
      logger.info(`Waiting ${delay} second(s) before starting tests...`);
      await sleep(delay * 1000);
    }

    await runOnceAndReport(() => runner.runTests(), timeout, options.out);
  };

  try {
    if (!options.watch) {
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
          runAndReport: (r) => runOnceAndReport(() => r.runTests(), timeout, options.out),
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
    if (options.killOnExit && target.wasSpawned) {
      await device.kill(target.pid).catch(() => {}); // already gone (crashed or exited)
    }
    stopForwarding();
  }
}

/**
 * With `--stdio pipe`, prints what spawned programs write to stdout and stderr, as frida's CLI does. Returns a function
 * that stops it, which must be called: the connected handler keeps the event loop alive.
 */
function forwardSpawnedOutput(device: Device, spawn: SpawnSettings): () => void {
  if (spawn.stdio !== "pipe") return () => {};
  const onOutput = (_pid: number, fd: number, data: Buffer): void => {
    (fd === 2 ? process.stderr : process.stdout).write(data);
  };
  device.output.connect(onOutput);
  return () => device.output.disconnect(onOutput);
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
    private readonly spawn: SpawnSettings,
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
        const target = await resolveTarget(this.device, this.targetDef, this.spawn);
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
