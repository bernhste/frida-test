// runner.ts
import type { Crash, Device, Message, Script, ScriptRuntime, Session, SessionDetachReason, SessionOptions } from "frida";
import { logger } from "./logger.js";
import type { HostMessage, RunAbort, RunOptions, RunSummary, TestSuiteResult } from "./protocol.js";
import { isAgentMessage } from "./protocol.js";
import { printTestSuiteResult } from "./reporter/console.js";
import { RunTracker } from "./run-tracker.js";
import type { Target } from "./target.js";

export type AgentRuntime = "qjs" | "v8";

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
}

export const DEFAULT_WATCHDOG_GRACE_MS = 5000;
// After the script dies mid-run, how long to wait for the session's `detached` signal (which carries the reason and
// any crash report) before reporting the crash without it.
const DETACH_REPORT_WAIT_MS = 1000;
// Killing or detaching from a target whose agent thread is blocked must not hang the CLI.
const ABORT_CLEANUP_TIMEOUT_MS = 5000;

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
  private activeRun?: { tracker: RunTracker; abort: (abort: RunAbort) => void };
  private watchdog?: ReturnType<typeof setTimeout>;
  private crashReportTimer?: ReturnType<typeof setTimeout>;
  private lost = false;
  private abandoned = false;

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
    const aborted = new Promise<RunAbort>((resolve) => {
      this.activeRun = { tracker, abort: resolve };
    });
    const runOptions: RunOptions = { acknowledgeSteps: true };
    const rpc = Promise.resolve(this.script.exports.runTests(this.verbose, runOptions) as Promise<RunSummary>);
    rpc.catch(() => {}); // still pending if the run is aborted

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
        throw this.fatalError ?? error;
      }
    }
    this.endRun();

    if ("abort" in outcome) {
      return await this.finishAbortedRun(tracker, outcome.abort);
    }
    if (this.fatalError !== undefined) {
      throw this.fatalError;
    }
    if (!this.resumed) {
      // --pause and no test resumed the target: let it run now, as it would have without the flag.
      await this.resumeTarget().catch((error: unknown) => logger.warn(`Failed to resume the target: ${(error as Error).message}`));
    }
    return outcome.summary;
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

  private async finishAbortedRun(tracker: RunTracker, abort: RunAbort): Promise<RunSummary> {
    const { summary, synthesizedSuites } = tracker.abort(abort);
    for (const suite of synthesizedSuites) {
      printTestSuiteResult(suite);
      this.results.push(suite);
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
      message += `: ${crash.summary}`;
      if (crash.report) logger.error(`Crash report:\n${crash.report}`);
    }
    this.abortRun({ reason: "crashed", message });
  }

  private armWatchdog(timeoutMs: number): void {
    this.clearWatchdog();
    const waitMs = timeoutMs + (this.options.watchdogGraceMs ?? DEFAULT_WATCHDOG_GRACE_MS);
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
      this.fatalError = new Error(message.stack ?? message.description);
      return;
    }

    const payload = message.payload;
    if (!isAgentMessage(payload)) {
      if (this.verbose) {
        logger.info(`Ignoring non-agent message: ${JSON.stringify(payload)}`);
      }
      return;
    }

    if (this.activeRun) {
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

    switch (payload.type) {
      case "resume-request":
        void this.onResumeRequest(script);
        break;
      case "agent-ready":
      case "run-started":
      case "step-started":
      case "test-finished":
        break;
      case "test-suite-started":
        logger.info(`Test suite "${payload.name}" started...`);
        break;
      case "test-suite-finished":
        logger.info(`Test suite "${payload.name}" finished.`);
        printTestSuiteResult(payload.result);
        this.results.push(payload.result);
        break;
      case "run-finished":
        break;
    }
  }
}
