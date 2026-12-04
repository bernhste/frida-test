// runner.ts
import type { Device, Message, Script, Session } from "frida";
import { logger } from "./logger.js";
import type { RunSummary, TestSuiteResult } from "./protocol.js";
import { isAgentMessage } from "./protocol.js";
import { printTestSuiteResult } from "./reporter/console.js";
import type { Target } from "./target.js";

export class TestRunner {
  private session?: Session;
  private script?: Script;
  private initialized = false;
  private readonly results: TestSuiteResult[] = [];
  private fatalError?: Error;

  constructor(
    private readonly device: Device,
    private readonly target: Target,
    private readonly agentBundle: string,
    private readonly verbose: boolean,
  ) {}

  get suiteResults(): readonly TestSuiteResult[] {
    return this.results;
  }

  get isInitialized(): boolean {
    return this.initialized;
  }

  /**
   * Creates and loads a script, failing with the agent's own error if it threw while loading (e.g. a
   * suite that touches `ObjC.classes` at the top level on Android). Frida reports such an exception as
   * an `error` message, not as a rejected `load()`, so without this check the failure would only
   * surface later as "unable to find method 'runTests'" because `rpc.exports` was never set.
   */
  private async createAndLoadScript(session: Session, bundle: string): Promise<Script> {
    const script = await session.createScript(bundle);
    script.message.connect((message, data) => this.onMessage(message, data));
    script.destroyed.connect(() => {
      this.fatalError ??= new Error("Script was destroyed unexpectedly");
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
    const session = await this.device.attach(this.target.pid);
    try {
      const script = await this.createAndLoadScript(session, bundle);

      if (this.target.wasSpawned) {
        await this.device.resume(this.target.pid);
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

    let summary: RunSummary;
    try {
      summary = await this.script.exports.runTests(this.verbose);
    } catch (error) {
      // An agent that threw while loading never set `rpc.exports`, so the call fails with "unable to
      // find method 'runTests'". Frida does not guarantee that the `error` message arrives before
      // `load()` resolves, so it may only be known now: report it instead of the RPC failure.
      throw this.fatalError ?? error;
    }
    if (this.fatalError !== undefined) {
      throw this.fatalError;
    }
    return summary;
  }

  async dispose(): Promise<void> {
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

  private onMessage(message: Message, _data: Buffer | null): void {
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

    switch (payload.type) {
      case "agent-ready":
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
