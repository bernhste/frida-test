import chalk from "chalk";
import type { Device } from "frida";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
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
import { printSuiteFailures } from "./reporter/failures.js";
import { NdjsonReporter } from "./reporter/ndjson.js";
import { printSummary } from "./reporter/summary.js";
import { failedFileSummary, mergeRunSummaries } from "./run-summary.js";
import { escapeControlChars } from "./sanitize.js";
import { TestRunner, type TestRunnerOptions } from "./runner.js";
import { resolveTarget, type SpawnSettings, type Target, type TargetDef } from "./target.js";
import { fridaTestVersion } from "./version.js";
import { startWatchLoop } from "./watch.js";

const usage = `
  Usage: frida-test [options] <path>...

  <path> is a directory, of which every *.test.ts file below it runs, or a *.test.ts file.

  Device, target and session options work as in frida's CLI (frida-tools), including the environment variables
  FRIDA_DEVICE, FRIDA_HOST, FRIDA_CERTIFICATE, FRIDA_ORIGIN, FRIDA_TOKEN and FRIDA_DEVICE_OPTIONS.
  FRIDA_TEST_REPORTER sets the reporter when --reporter isn't given.
  FRIDA_TEST_TIMEOUT_FACTOR sets the timeout factor when --timeout-factor isn't given.
  FRIDA_TEST_WATCHDOG_GRACE_MS sets how long past a step's timeout the agent may stay silent before it counts as
  blocked (default: 5000).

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
    -f, --spawn <target>            Spawn the app or program (--file, as in frida, works too)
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
    -o, --output <path>             Path of the output file for the JSON report (default: disabled)
    -g, --grep <regex>              Run only tests whose full name (describe names and test name, joined by spaces)
                                    matches REGEX, case-insensitively; the others are reported as skipped
    --reporter <pretty|ndjson|failures>
                                    "failures" prints only what failed and the summary; "ndjson" streams one JSON
                                    record per line to stdout, and prints for people to stderr (default: pretty, or
                                    $FRIDA_TEST_REPORTER)
    -t, --timeout <s>               Abort the run after this many seconds (default: 600, 0 disables)
    --timeout-factor <number>       Multiply the timeouts of all tests and hooks, e.g. 4 or 1.5 on a slow machine; not
                                    -t (default: 1, or $FRIDA_TEST_TIMEOUT_FACTOR)
    -d, --delay <s>                 Start running the test suites after this many seconds, e.g. 0.5 (default: 0)
    --isolate                       Run each test file in a freshly spawned target, killed afterwards (requires -f)
    -k, --keep-bundle               Keep the generated agent bundle in .frida-test-cache/
    -w, --watch                     Re-run on changes to <path>... without re-spawning/re-attaching
    -v, --verbose                   Enable verbose logging
    -h, --help                      Show this help message
    --version                       Show the version of frida-test

  Examples:
    frida-test -U -f org.owasp.mastestapp ./test -o ./testing/reports/out.json
    frida-test -H 192.168.1.10:27042 --token secret -p 4926 ./src/hooks.test.ts
    FRIDA_DEVICE=emulator-5554 frida-test -f com.android.settings ./test
`;

let mustExitExplicitly = false;
let ndjson: NdjsonReporter | undefined;
let failuresOnly = false;
const reportedErrors = new WeakSet<object>();

function reportError(error: unknown): void {
  if (ndjson === undefined || (typeof error === "object" && error !== null && reportedErrors.has(error))) return;
  if (typeof error === "object" && error !== null) reportedErrors.add(error);
  ndjson.error(error);
}

async function runOnceAndReport(run: () => Promise<RunSummary>, timeout: number, outPath: string | undefined): Promise<void> {
  ndjson?.runStart();
  try {
    await runAndReport(run, timeout, outPath);
  } catch (error) {
    reportError(error);
    throw error;
  }
}

async function runAndReport(run: () => Promise<RunSummary>, timeout: number, outPath: string | undefined): Promise<void> {
  let timerId: ReturnType<typeof globalThis.setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    if (timeout > 0) {
      timerId = globalThis.setTimeout(() => {
        reject(new Error(`Test execution timed out after ${timeout} second(s)`));
      }, timeout * 1000);
    }
  });

  let summary: RunSummary;
  try {
    const testsPromise = run();
    testsPromise.catch(() => {});
    summary = await Promise.race([testsPromise, timeoutPromise]);
  } finally {
    if (timerId) globalThis.clearTimeout(timerId);
  }

  if (outPath) {
    await writeRunSummaryJson(summary, outPath);
  }

  printSummary(summary, { failuresOnly });
  ndjson?.runEnd(summary);

  process.exitCode = exitCodeFor(summary);
}

async function main(): Promise<void> {
  const options = parseCliOptions(process.argv.slice(2), process.env);

  if (options.help) {
    console.log(usage);
    return;
  }
  if (options.version) {
    console.log(fridaTestVersion());
    return;
  }

  logger.setVerbose(options.verbose);

  if (
    typeof options.device === "object" &&
    "host" in options.device &&
    options.device.token !== undefined &&
    options.device.certificate === undefined
  ) {
    logger.warn("--token without --certificate: the token is sent to the frida-server unencrypted");
  }

  const { srcPaths: positionals, target: targetDef, delay, timeout } = options;
  let spawn = options.spawn;
  const runnerOptions: TestRunnerOptions = options.runner;
  if (options.reporter === "ndjson") {
    const reporter = new NdjsonReporter();
    ndjson = reporter;
    runnerOptions.onEvent = (event) => reporter.event(event);
    // Reserve stdout exclusively for NDJSON records.
    console.log = console.error;
    // Pipe local child stdio by default so target stdout doesn't corrupt NDJSON; remote targets don't share host stdout.
    if (options.device === "local") {
      if (spawn.stdio === undefined) spawn = { ...spawn, stdio: "pipe" };
      else if (spawn.stdio === "inherit") logger.warn("--stdio inherit: what the spawned program writes to stdout is mixed into the ndjson records");
    }
  }
  if (options.reporter === "failures") {
    failuresOnly = true;
    runnerOptions.printSuite = printSuiteFailures;
    runnerOptions.printOutput = false;
  }
  const bundleOptions: BundleAgentOptions = options.bundle;

  logger.info(`Collecting tests from ${positionals.join(", ")}...`);
  const testSuitePaths = await collectTestSuitePaths(positionals);

  if (options.isolate) {
    logger.info(`Resolving devices...`);
    const device = await resolveDevice(options.device, options.deviceOptions);
    const stopForwarding = forwardSpawnedOutput(device, spawn);
    const isolated = new IsolatedRun(device, targetDef, spawn, testSuitePaths, bundleOptions, runnerOptions, options.verbose, delay);
    try {
      await runOnceAndReport(() => isolated.run(), timeout, options.output);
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

    await runOnceAndReport(() => runner.runTests(), timeout, options.output);
  };

  try {
    if (!options.watch) {
      await runFirst();
    } else {
      try {
        await runFirst();
      } catch (error) {
        logger.error(`Run failed: ${(error as Error).message}`);
        reportError(error);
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
          runAndReport: (r) => runOnceAndReport(() => r.runTests(), timeout, options.output),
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
      await device.kill(target.pid).catch(() => {});
    }
    stopForwarding();
  }
}

function forwardSpawnedOutput(device: Device, spawn: SpawnSettings): () => void {
  if (spawn.stdio !== "pipe") return () => {};
  const decoders = new Map<string, StringDecoder>();
  const onOutput = (pid: number, fd: number, data: Buffer): void => {
    if (ndjson !== undefined) {
      ndjson.targetOutput(pid, fd, data);
      return;
    }
    const key = `${pid}:${fd}`;
    let decoder = decoders.get(key);
    if (decoder === undefined) {
      decoder = new StringDecoder("utf8");
      decoders.set(key, decoder);
    }
    // Frida signals EOF with an empty buffer.
    const text = data.length === 0 ? decoder.end() : decoder.write(data);
    if (data.length === 0) decoders.delete(key);
    if (text !== "") (fd === 2 ? process.stderr : process.stdout).write(escapeControlChars(text));
  };
  device.output.connect(onOutput);
  return () => device.output.disconnect(onOutput);
}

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
        const [suite] = summary.testSuitesResults;
        (this.runnerOptions.printSuite ?? printTestSuiteResult)(suite);
        if (suite.testResult !== undefined) this.runnerOptions.onEvent?.({ type: "test", suite: name, path: [name], result: suite.testResult });
        this.runnerOptions.onEvent?.({ type: "suite", result: suite });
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
    await this.device.kill(current.target.pid).catch(() => {});
  }
}

function flushStdioAndExit(): void {
  process.stdout.write("", () => process.stderr.write("", () => process.exit()));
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
    reportError(error);
    process.exitCode = 1;
  })
  .finally(() => {
    if (mustExitExplicitly) flushStdioAndExit();
  });
