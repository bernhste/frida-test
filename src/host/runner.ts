// runner.ts
import type { Crash, Device, LogLevel, Message, Script, ScriptRuntime, Session, SessionDetachReason, SessionOptions } from "frida";
import { getProjectRoot } from "./bundler.js";
import { logger } from "./logger.js";
import type {
  AgentMessage,
  HostMessage,
  PlannedSuite,
  RunAbort,
  RunOptions,
  RunSummary,
  SourceLocation,
  StepKind,
  TestResult,
  TestSuiteResult,
} from "./protocol.js";
import { isAgentMessage, isAgentMessageType, isRunSummary } from "./protocol.js";
import { printTestSuiteResult } from "./reporter/console.js";
import { RunTracker } from "./run-tracker.js";
import { escapeControlChars, escapeControlCharsDeep } from "./sanitize.js";
import type { Target } from "./target.js";
import { resolveLocation, resolveLocations, TestOutputCollector, type OutputCursor } from "./test-output.js";

export type AgentRuntime = "qjs" | "v8";

/**
 * What happens during a run, as it happens, for reporters that stream it (`--reporter ndjson`). Paths hold the names
 * from the suite's top-level node down to the test; locations and output are as in the run's results.
 */
export type RunEvent =
  | { type: "plan"; suites: PlannedSuite[] }
  | { type: "suite-start"; name: string }
  | { type: "test-start"; suite: string; path: string[]; location?: SourceLocation }
  /** A line the agent logged. `step` and `path` tell what was running, when anything was. */
  | { type: "output"; level: string; text: string; suite?: string; path?: string[]; step?: StepKind; location?: SourceLocation }
  /** A test finished: one per test that ran, and, when its suite finishes, one per test of it that did not run. */
  | { type: "test"; suite: string; path: string[]; result: TestResult }
  | { type: "suite"; result: TestSuiteResult };

export interface TestRunnerOptions {
  /** GumJS runtime to load the agent into; Frida's default (QuickJS) when unset. */
  runtime?: AgentRuntime;
  /**
   * `--pause`: keep a spawned target paused after the agent loads, until a test calls `fridaTest.resume()`; it is
   * resumed once the run ends if no test did. Has no effect on an attached target.
   */
  pause?: boolean;
  /** Options to attach with (`--realm`, `--exceptor`, `--disable-exit-monitor`, ...); Frida's defaults when unset. */
  session?: SessionOptions;
  /** How long past a step's own timeout the host waits for the agent before declaring its thread blocked. */
  watchdogGraceMs?: number;
  /** Run only the tests whose full name matches this regular expression (see `RunOptions.testNamePattern`). */
  testNamePattern?: string;
  /** Called with each event of a run, as it happens. */
  onEvent?: (event: RunEvent) => void;
  /** Directory the agent's test file paths are relative to (see `resolveSourceFile`); the project root by default. */
  projectRoot?: string;
}

export const DEFAULT_WATCHDOG_GRACE_MS = 5000;
// After the script dies mid-run, how long to wait for the session's `detached` signal (which carries the reason and
// any crash report) before reporting the crash without it.
const DETACH_REPORT_WAIT_MS = 1000;
// Killing or detaching from a target whose agent thread is blocked must not hang the CLI.
const ABORT_CLEANUP_TIMEOUT_MS = 5000;
// The longest delay setTimeout() keeps; a longer one fires at once.
const MAX_TIMER_MS = 2 ** 31 - 1;

/** Whether `promise` settled within `ms`, either way. */
async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  const settled = promise.then(
    () => true as const,
    () => true as const,
  );
  try {
    return await Promise.race([settled, gaveUp]);
  } finally {
    clearTimeout(timer);
  }
}

export class TestRunner {
  private session?: Session;
  private script?: Script;
  private initialized = false;
  private readonly results: TestSuiteResult[] = [];
  private fatalError?: Error;
  private resumed = false;
  /** Set while `runTests()` is waiting on the agent. */
  private activeRun?: {
    tracker: RunTracker;
    abort: (abort: RunAbort) => void;
    output: TestOutputCollector;
    printed: OutputCursor;
    reported: ReportedTests;
  };
  private watchdog?: ReturnType<typeof setTimeout>;
  private crashReportTimer?: ReturnType<typeof setTimeout>;
  private lost = false;
  private abandoned = false;
  private projectRootDir?: string;

  constructor(
    private readonly device: Device,
    private readonly target: Target,
    private readonly agentBundle: string,
    private readonly verbose: boolean,
    private readonly options: TestRunnerOptions = {},
  ) {}

  get suiteResults(): readonly TestSuiteResult[] {
    return this.results;
  }

  get isInitialized(): boolean {
    return this.initialized;
  }

  /** The last run was aborted (crash or blocked agent), so the target can't take another agent. */
  get isTargetLost(): boolean {
    return this.lost;
  }

  /**
   * A session to an attached target whose agent thread is blocked could not be detached, and keeps the Node.js event loop
   * alive: the CLI has to exit explicitly.
   */
  get hasAbandonedSession(): boolean {
    return this.abandoned;
  }

  /**
   * Creates and loads a script, failing with the agent's own error if it threw while loading (e.g. a
   * suite that touches `ObjC.classes` at the top level on Android). Frida reports such an exception as
   * an `error` message, not as a rejected `load()`, so without this check the failure would only
   * surface later as "unable to find method 'runTests'" because `rpc.exports` was never set.
   */
  private async createAndLoadScript(session: Session, bundle: string): Promise<Script> {
    const { runtime } = this.options;
    const script =
      runtime === undefined ? await session.createScript(bundle) : await session.createScript(bundle, { runtime: runtime as ScriptRuntime });
    script.message.connect((message, data) => this.onMessage(script, message, data));
    const printLog = script.logHandler;
    script.logHandler = (level: LogLevel, text: string): void => {
      // What a test logs is printed as it is otherwise: escape sequences in it would reach the terminal.
      const safeText = escapeControlChars(text);
      this.onLog(level, safeText);
      printLog(level, safeText);
    };
    script.destroyed.connect(() => {
      this.fatalError ??= new Error("Script was destroyed unexpectedly");
      // The RPC call fails as soon as the script is gone; give the session's `detached` signal a moment to say why.
      if (this.activeRun && this.crashReportTimer === undefined) {
        this.crashReportTimer = setTimeout(
          () => this.abortRun({ reason: "crashed", message: "the agent script was destroyed while the test ran" }),
          DETACH_REPORT_WAIT_MS,
        );
      }
    });
    await script.load();
    if (this.fatalError !== undefined) {
      await script.unload().catch(() => {});
      throw this.fatalError;
    }
    return script;
  }

  /**
   * Attaches to the target and loads the agent bundle (by default the one passed to the
   * constructor). Rejects with the agent's error if the bundle throws while loading; the runner then
   * stays uninitialized, so `--watch` can call `initialize()` again with a fixed bundle.
   */
  async initialize(bundle: string = this.agentBundle): Promise<void> {
    if (this.initialized) {
      throw new Error("TestRunner already initialized");
    }

    this.fatalError = undefined;
    this.lost = false;
    const sessionOptions = this.options.session;
    const session =
      sessionOptions === undefined || Object.keys(sessionOptions).length === 0
        ? await this.device.attach(this.target.pid)
        : await this.device.attach(this.target.pid, sessionOptions);
    session.detached.connect((reason, crash) => this.onDetached(reason, crash));
    try {
      const script = await this.createAndLoadScript(session, bundle);

      if (!this.target.wasSpawned) {
        this.resumed = true;
      } else if (!this.options.pause) {
        await this.resumeTarget();
      }

      this.session = session;
      this.script = script;
      this.initialized = true;
    } catch (error) {
      await session.detach().catch(() => {});
      throw error;
    }
  }

  /**
   * Reloads a new agent bundle into the already-attached process, without re-spawning or
   * re-attaching: unloads the current script (which reverts any Interceptor hooks etc. it
   * installed) and loads a fresh one on the same session. Used by `--watch` to re-run tests
   * against edited suites without restarting the target.
   */
  async reload(newBundle: string): Promise<void> {
    if (!this.initialized || this.session === undefined) {
      throw new Error("TestRunner not initialized; call initialize() first");
    }

    if (this.script) {
      try {
        await this.script.unload();
      } catch (error) {
        logger.warn(`Failed to unload previous script: ${(error as Error).message}`);
      }
      this.script = undefined;
    }

    this.fatalError = undefined;
    this.results.length = 0;
    this.script = await this.createAndLoadScript(this.session, newBundle);
  }

  async runTests(): Promise<RunSummary> {
    if (!this.initialized) {
      throw new Error("TestRunner not initialized; call initialize() first");
    }
    if (this.fatalError !== undefined) {
      throw this.fatalError;
    }
    if (this.script === undefined) {
      throw new Error("No agent script loaded");
    }

    const tracker = new RunTracker();
    const output = new TestOutputCollector();
    const aborted = new Promise<RunAbort>((resolve) => {
      this.activeRun = { tracker, abort: resolve, output, printed: output.cursor(), reported: new ReportedTests() };
    });
    const runOptions: RunOptions = { acknowledgeSteps: true };
    if (this.options.testNamePattern !== undefined) runOptions.testNamePattern = this.options.testNamePattern;
    const rpc = Promise.resolve(this.script.exports.runTests(this.verbose, runOptions) as Promise<RunSummary>);
    rpc.catch(() => {}); // still pending if the run is aborted

    const run = this.activeRun!;
    let outcome: { summary: RunSummary } | { abort: RunAbort };
    try {
      outcome = await Promise.race([rpc.then((summary) => ({ summary })), aborted.then((abort) => ({ abort }))]);
    } catch (error) {
      if (this.crashReportTimer !== undefined) {
        // The script died under the run: wait for the crash to be reported (or the report timer to give up).
        outcome = { abort: await aborted };
      } else {
        // An agent that threw while loading never set `rpc.exports`, so the call fails with "unable to find method
        // 'runTests'". Frida does not guarantee that the `error` message arrives before `load()` resolves, so it may
        // only be known now: report it instead of the RPC failure.
        this.endRun();
        throw this.fatalError ?? untrustedError(error);
      }
    }
    this.endRun();

    if ("abort" in outcome) {
      return await this.finishAbortedRun(tracker, outcome.abort, run);
    }
    if (this.fatalError !== undefined) {
      throw this.fatalError;
    }
    if (!isRunSummary(outcome.summary)) {
      throw new Error("The agent's runTests() returned a malformed run summary");
    }
    const summary = escapeControlCharsDeep(outcome.summary);
    // The summary repeats the results the agent already reported suite by suite, as separate objects.
    const summaryOutput = output.cursor();
    for (const suite of summary.testSuitesResults) {
      if (suite.testResult !== undefined) resolveLocations(suite.testResult, this.projectRoot());
      summaryOutput.attachSuite(suite);
    }
    if (!this.resumed) {
      // --pause and no test resumed the target: let it run now, as it would have without the flag.
      await this.resumeTarget().catch((error: unknown) => logger.warn(`Failed to resume the target: ${(error as Error).message}`));
    }
    return summary;
  }

  private endRun(): void {
    this.activeRun = undefined;
    this.clearWatchdog();
    if (this.crashReportTimer !== undefined) {
      clearTimeout(this.crashReportTimer);
      this.crashReportTimer = undefined;
    }
  }

  private abortRun(abort: RunAbort): void {
    this.activeRun?.abort(abort);
  }

  private async finishAbortedRun(
    tracker: RunTracker,
    abort: RunAbort,
    run: { output: TestOutputCollector; printed: OutputCursor; reported: ReportedTests },
  ): Promise<RunSummary> {
    const { summary, synthesizedSuites } = tracker.abort(abort);
    run.output.finishAll();
    for (const suite of synthesizedSuites) {
      run.printed.attachSuite(suite);
      this.reportSuite(suite, run.reported);
    }
    logger.error(`Run aborted: ${abort.message}`);

    // The script is dead or its thread is stuck, so don't try to unload it. A blocked agent thread also blocks any
    // agent loaded later, so the target is of no further use.
    const session = this.session;
    this.script = undefined;
    this.session = undefined;
    this.initialized = false;
    this.lost = true;
    if (abort.reason === "timeout") {
      if (this.target.wasSpawned) {
        await settlesWithin(this.device.kill(this.target.pid), ABORT_CLEANUP_TIMEOUT_MS);
      }
      if (session !== undefined && !(await settlesWithin(session.detach(), ABORT_CLEANUP_TIMEOUT_MS))) {
        this.abandoned = true;
      }
    }
    return summary;
  }

  private onDetached(reason: SessionDetachReason, crash: Crash | null): void {
    if (reason === "application-requested" || this.activeRun === undefined) return;
    let message = `the target detached (${reason})`;
    if (crash) {
      message += `: ${escapeControlChars(crash.summary)}`;
      if (crash.report) logger.error(`Crash report:\n${escapeControlChars(crash.report)}`);
    }
    this.abortRun({ reason: "crashed", message });
  }

  private armWatchdog(timeoutMs: number): void {
    this.clearWatchdog();
    const waitMs = Math.min(timeoutMs + (this.options.watchdogGraceMs ?? DEFAULT_WATCHDOG_GRACE_MS), MAX_TIMER_MS);
    this.watchdog = setTimeout(() => {
      this.abortRun({
        reason: "timeout",
        message: `the agent did not respond within ${waitMs}ms of starting a step with a ${timeoutMs}ms timeout; its JavaScript thread is blocked (e.g. a synchronous endless loop or a native call that never returns)`,
      });
    }, waitMs);
  }

  private clearWatchdog(): void {
    if (this.watchdog !== undefined) {
      clearTimeout(this.watchdog);
      this.watchdog = undefined;
    }
  }

  private async resumeTarget(): Promise<void> {
    if (this.resumed) return;
    this.resumed = true;
    await this.device.resume(this.target.pid);
  }

  private async onResumeRequest(script: Script): Promise<void> {
    try {
      await this.resumeTarget();
    } catch (error) {
      logger.warn(`Failed to resume the target: ${(error as Error).message}`);
    } finally {
      const ack: HostMessage = { type: "resume-ack" };
      script.post(ack);
    }
  }

  async dispose(): Promise<void> {
    this.endRun();
    if (this.script) {
      try {
        await this.script.unload();
      } catch (error) {
        logger.warn(`Failed to unload script: ${(error as Error).message}`);
      }
    }
    if (this.session) {
      try {
        await this.session.detach();
      } catch (error) {
        logger.warn(`Failed to detach session: ${(error as Error).message}`);
      }
    }
    this.script = undefined;
    this.session = undefined;
    this.initialized = false;
  }

  private onMessage(script: Script, message: Message, _data: Buffer | null): void {
    if (message.type === "error") {
      this.fatalError = new Error(escapeControlChars(String(message.stack ?? message.description)));
      return;
    }

    // The agent runs the test files, which are not trusted: act only on messages of the expected shape, and escape the
    // text in them before it is kept, printed or reported.
    const received: unknown = message.payload;
    if (!isAgentMessage(received)) {
      const type = typeof received === "object" && received !== null ? (received as { type?: unknown }).type : undefined;
      if (isAgentMessageType(type)) {
        logger.warn(`Ignoring a malformed "${type}" message from the agent.`);
      } else if (this.verbose) {
        logger.info(`Ignoring non-agent message: ${JSON.stringify(received)}`);
      }
      return;
    }
    const payload = escapeControlCharsDeep(received);

    this.resolvePayloadLocations(payload);

    if (this.activeRun) {
      if (payload.type === "test-finished") {
        const output = this.activeRun.output.finish(payload.path);
        if (output !== undefined) payload.result.output = output;
      }
      this.activeRun.tracker.onMessage(payload);
      if (payload.type === "step-started") {
        this.armWatchdog(payload.timeoutMs);
        const ack: HostMessage = { type: "step-ack" };
        script.post(ack);
      } else if (payload.type !== "resume-request") {
        // The step's test or suite is over (`resume-request` comes from inside a running step, so keeps the watchdog).
        this.clearWatchdog();
      }
    }

    const run = this.activeRun;
    switch (payload.type) {
      case "resume-request":
        void this.onResumeRequest(script);
        break;
      case "run-started":
        this.emit({ type: "plan", suites: payload.suites });
        break;
      case "step-started":
        if (payload.step === "test" && payload.suite !== undefined) {
          this.emit({ type: "test-start", suite: payload.suite, path: payload.path, ...(payload.location && { location: payload.location }) });
        }
        break;
      case "test-finished":
        run?.reported.add(payload.path);
        this.emit({ type: "test", suite: payload.suite, path: payload.path, result: payload.result });
        break;
      case "agent-ready":
      case "run-finished":
        break;
      case "test-suite-started":
        logger.info(`Test suite "${payload.name}" started...`);
        this.emit({ type: "suite-start", name: payload.name });
        break;
      case "test-suite-finished":
        logger.info(`Test suite "${payload.name}" finished.`);
        run?.printed.attachSuite(payload.result);
        this.reportSuite(payload.result, run?.reported);
        break;
    }
  }

  /** Prints a finished suite and passes it on, after a `test` event for each of its tests that had none yet. */
  private reportSuite(suite: TestSuiteResult, reported: ReportedTests | undefined): void {
    if (this.options.onEvent !== undefined && suite.testResult !== undefined) {
      for (const { path, result } of leavesOf(suite.testResult)) {
        if (reported?.take(path)) continue;
        this.emit({ type: "test", suite: suite.name, path, result });
      }
    }
    printTestSuiteResult(suite);
    this.results.push(suite);
    this.emit({ type: "suite", result: suite });
  }

  private onLog(level: LogLevel, text: string): void {
    const step = this.activeRun?.tracker.currentStep;
    if (step !== undefined) this.activeRun!.output.record(step.step, step.path, { level, text });
    if (this.options.onEvent === undefined) return;
    this.emit({
      type: "output",
      level,
      text,
      ...(step !== undefined && {
        ...(step.suite !== undefined && { suite: step.suite }),
        path: step.path,
        step: step.step,
        ...(step.location !== undefined && { location: step.location }),
      }),
    });
  }

  private emit(event: RunEvent): void {
    this.options.onEvent?.(event);
  }

  private projectRoot(): string {
    return (this.projectRootDir ??= this.options.projectRoot ?? getProjectRoot());
  }

  /** Makes the test file paths in an agent message relative to the current directory. */
  private resolvePayloadLocations(payload: AgentMessage): void {
    switch (payload.type) {
      case "step-started":
        if (payload.location !== undefined) payload.location = resolveLocation(payload.location, this.projectRoot());
        break;
      case "test-finished":
        resolveLocations(payload.result, this.projectRoot());
        break;
      case "test-suite-finished":
        if (payload.result.testResult !== undefined) resolveLocations(payload.result.testResult, this.projectRoot());
        break;
    }
  }
}

/** `error`, an error of the RPC call whose message the agent may have chosen, with its message escaped. */
function untrustedError(error: unknown): unknown {
  if (error instanceof Error) error.message = escapeControlChars(error.message);
  return error;
}

/** The tests a run has reported a `test` event for, by path; tests with the same path are counted. */
class ReportedTests {
  private readonly counts = new Map<string, number>();

  add(path: readonly string[]): void {
    const key = JSON.stringify(path);
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
  }

  /** Whether a test at `path` was reported and not yet taken. */
  take(path: readonly string[]): boolean {
    const key = JSON.stringify(path);
    const count = this.counts.get(key) ?? 0;
    if (count === 0) return false;
    this.counts.set(key, count - 1);
    return true;
  }
}

/** The tests (leaves) of a result tree, with their paths, in run order. */
function leavesOf(result: TestResult, parentPath: readonly string[] = []): { path: string[]; result: TestResult }[] {
  const path = [...parentPath, result.name];
  if (result.children === undefined) return [{ path, result }];
  return result.children.flatMap((child) => leavesOf(child, path));
}
