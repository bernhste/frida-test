import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { Device } from "frida";
import type { RunSummary } from "../../src/host/protocol.js";
import { TestRunner, type TestRunnerOptions } from "../../src/host/runner.js";

type Handler = (...args: any[]) => void;

function signal() {
  const handlers: Handler[] = [];
  return { connect: (h: Handler) => void handlers.push(h), emit: (...a: unknown[]) => handlers.forEach((h) => h(...a)) };
}

const summary: RunSummary = { total: 1, passed: 1, failed: 0, skipped: 0, durationMs: 1, testSuitesResults: [] };

// What Frida reports when a suite throws at the top level while the agent bundle loads.
const loadErrorStack = "Error: boom at load\n    at <anonymous> (../../tests/loadError.test.ts:6:11)";
const loadErrorMessage = { type: "error", description: "Error: boom at load", stack: loadErrorStack };
// What the RPC call fails with when the agent never got to set `rpc.exports`.
const missingRunTests = () => new Error("unable to find method 'runTests'");

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the promise to reject");
}

function setup(opts: { wasSpawned?: boolean; options?: TestRunnerOptions } = {}) {
  const message = signal();
  const destroyed = signal();
  const detached = signal();
  const script = {
    message,
    destroyed,
    load: jest.fn(async () => {}),
    unload: jest.fn(async () => {}),
    post: jest.fn((_message: unknown) => {}),
    exports: { runTests: jest.fn(async (_v: boolean, _o?: unknown): Promise<RunSummary> => summary) },
  };
  const session = {
    detached,
    createScript: jest.fn(async (_src: string, _options?: unknown) => script),
    detach: jest.fn(async () => {}),
  };
  const device = {
    attach: jest.fn(async (_pid: number, _options?: unknown) => session),
    resume: jest.fn(async (_pid: number) => {}),
    kill: jest.fn(async (_pid: number) => {}),
  };
  const runner = new TestRunner(device as unknown as Device, { pid: 42, wasSpawned: opts.wasSpawned ?? false }, "BUNDLE", true, opts.options);
  /** Sends `payload` from the agent, as `send(payload)` would. */
  const send = (payload: unknown) => message.emit({ type: "send", payload }, null);
  return { runner, device, session, script, message, destroyed, detached, send };
}

/** Makes the agent's `runTests` RPC hang, the way it does while tests run, until the returned function settles it. */
function hangRunTests(script: ReturnType<typeof setup>["script"]): { reject: (error: Error) => void } {
  let reject!: (error: Error) => void;
  script.exports.runTests.mockImplementationOnce(
    () =>
      new Promise<RunSummary>((_resolve, rej) => {
        reject = rej;
      }),
  );
  return { reject: (error) => reject(error) };
}

const suiteFinished = (name: string, status: "passed" | "failed" = "passed") => ({
  type: "test-suite-finished",
  name,
  result: { name, status, testResult: { name, status, durationMs: 1, children: [{ name: "t", status, durationMs: 1 }] } },
});

let log: jest.SpiedFunction<typeof console.log>;
beforeEach(() => {
  log = jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe("TestRunner", () => {
  it("attaches, loads the bundle and does not resume an attached target", async () => {
    const { runner, device, session, script } = setup();
    await runner.initialize();
    expect(device.attach).toHaveBeenCalledWith(42);
    expect(session.createScript).toHaveBeenCalledWith("BUNDLE");
    expect(script.load).toHaveBeenCalled();
    expect(device.resume).not.toHaveBeenCalled();
  });

  it("attaches with the given session options", async () => {
    const { runner, device } = setup({ options: { session: { exitMonitor: false, realm: "emulated" as never } } });
    await runner.initialize();
    expect(device.attach).toHaveBeenCalledWith(42, { exitMonitor: false, realm: "emulated" });
  });

  it("resumes a spawned target after loading the script", async () => {
    const { runner, device } = setup({ wasSpawned: true });
    await runner.initialize();
    expect(device.resume).toHaveBeenCalledWith(42);
  });

  it("rejects double initialization", async () => {
    const { runner } = setup();
    await runner.initialize();
    await expect(runner.initialize()).rejects.toThrow(/already initialized/);
  });

  it("detaches the session and rethrows if loading fails", async () => {
    const { runner, session, script } = setup();
    script.load.mockRejectedValueOnce(new Error("load failed"));
    await expect(runner.initialize()).rejects.toThrow("load failed");
    expect(session.detach).toHaveBeenCalled();
  });

  it("requires initialize() before runTests()", async () => {
    await expect(setup().runner.runTests()).rejects.toThrow(/not initialized/);
  });

  it("runs tests via the agent export, passing verbose", async () => {
    const { runner, script } = setup();
    await runner.initialize();
    expect(await runner.runTests()).toBe(summary);
    expect(script.exports.runTests).toHaveBeenCalledWith(true, { acknowledgeSteps: true });
  });

  it("collects suite results from agent messages and prints them", async () => {
    const { runner, message } = setup();
    await runner.initialize();
    const result = { name: "s", status: "passed" as const };
    message.emit({ type: "send", payload: { type: "test-suite-started", name: "s" } }, null);
    message.emit({ type: "send", payload: { type: "test-suite-finished", name: "s", result } }, null);
    message.emit({ type: "send", payload: { type: "agent-ready" } }, null);
    message.emit({ type: "send", payload: { unrelated: true } }, null);
    expect(runner.suiteResults).toEqual([result]);
    expect(log).toHaveBeenCalled();
  });

  it("throws the agent error after runTests when the script reports an error", async () => {
    const { runner, message } = setup();
    await runner.initialize();
    message.emit({ type: "error", description: "desc", stack: "the stack" }, null);
    await expect(runner.runTests()).rejects.toThrow("the stack");
  });

  it("falls back to description when the error has no stack", async () => {
    const { runner, message } = setup();
    await runner.initialize();
    message.emit({ type: "error", description: "desc" }, null);
    await expect(runner.runTests()).rejects.toThrow("desc");
  });

  it("throws when the script is destroyed unexpectedly", async () => {
    const { runner, destroyed } = setup();
    await runner.initialize();
    destroyed.emit();
    await expect(runner.runTests()).rejects.toThrow(/destroyed unexpectedly/);
  });

  it("dispose unloads and detaches, and allows re-initialization", async () => {
    const { runner, script, session } = setup();
    await runner.initialize();
    await runner.dispose();
    expect(script.unload).toHaveBeenCalled();
    expect(session.detach).toHaveBeenCalled();
    await expect(runner.runTests()).rejects.toThrow(/not initialized/);
    await expect(runner.initialize()).resolves.toBeUndefined();
  });

  it("dispose swallows unload/detach failures with a warning", async () => {
    const { runner, script, session } = setup();
    await runner.initialize();
    script.unload.mockRejectedValueOnce(new Error("u"));
    session.detach.mockRejectedValueOnce(new Error("d"));
    await expect(runner.dispose()).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalledTimes(2);
  });

  it("dispose is a no-op before initialization", async () => {
    await expect(setup().runner.dispose()).resolves.toBeUndefined();
  });

  describe("an agent that throws while loading", () => {
    it("initialize() rejects with the agent's error when it arrives during load, and cleans up", async () => {
      const { runner, device, session, script, message } = setup({ wasSpawned: true });
      script.load.mockImplementationOnce(async () => message.emit(loadErrorMessage, null));
      script.exports.runTests.mockRejectedValue(missingRunTests());

      const error = await rejection(runner.initialize());

      expect(error.message).toBe(loadErrorStack);
      expect(script.unload).toHaveBeenCalled();
      expect(session.detach).toHaveBeenCalled();
      expect(device.resume).not.toHaveBeenCalled();
      expect(runner.isInitialized).toBe(false);
    });

    it("runTests() rejects with the agent's error when it arrives after load but before the RPC fails", async () => {
      const { runner, script, message } = setup();
      await runner.initialize();
      script.exports.runTests.mockImplementationOnce(async () => {
        message.emit(loadErrorMessage, null);
        throw missingRunTests();
      });

      const error = await rejection(runner.runTests());

      expect(error.message).toBe(loadErrorStack);
      expect(error.message).not.toMatch(/unable to find method/);
    });

    it("runTests() rejects with the agent's error, without calling the RPC, when it arrived after initialize()", async () => {
      const { runner, script, message } = setup();
      await runner.initialize();
      message.emit(loadErrorMessage, null);
      script.exports.runTests.mockRejectedValue(missingRunTests());

      const error = await rejection(runner.runTests());

      expect(error.message).toBe(loadErrorStack);
      expect(script.exports.runTests).not.toHaveBeenCalled();
    });

    it("runTests() rejects with the RPC error itself when the agent reported no error", async () => {
      const { runner, script } = setup();
      await runner.initialize();
      script.exports.runTests.mockRejectedValueOnce(new Error("rpc failed"));
      await expect(runner.runTests()).rejects.toThrow("rpc failed");
    });

    it("a run without agent errors resolves with the agent's summary", async () => {
      const { runner } = setup();
      await runner.initialize();
      await expect(runner.runTests()).resolves.toBe(summary);
    });

    it("initialize() can be retried with a fixed bundle after the agent threw while loading", async () => {
      const { runner, device, session, script, message } = setup({ wasSpawned: true });
      script.load.mockImplementationOnce(async () => message.emit(loadErrorMessage, null));
      await expect(runner.initialize()).rejects.toThrow(loadErrorStack);

      await runner.initialize("FIXED");

      expect(session.createScript).toHaveBeenLastCalledWith("FIXED");
      expect(device.resume).toHaveBeenCalledTimes(1);
      expect(runner.isInitialized).toBe(true);
      await expect(runner.runTests()).resolves.toBe(summary);
    });

    it("reload() rejects with the agent's error when it arrives during load, and runTests() keeps reporting it", async () => {
      const { runner, script, message } = setup();
      await runner.initialize();
      script.load.mockImplementationOnce(async () => message.emit(loadErrorMessage, null));
      script.exports.runTests.mockRejectedValue(missingRunTests());

      const error = await rejection(runner.reload("BROKEN"));

      expect(error.message).toBe(loadErrorStack);
      expect(script.unload).toHaveBeenCalledTimes(2); // the previous script and the one that threw
      expect((await rejection(runner.runTests())).message).toBe(loadErrorStack);
      expect(script.exports.runTests).not.toHaveBeenCalled();
    });

    it("reload() rejects with the agent's error when it arrives only once the RPC fails", async () => {
      const { runner, script, message } = setup();
      await runner.initialize();
      await runner.reload("BROKEN");
      script.exports.runTests.mockImplementationOnce(async () => {
        message.emit(loadErrorMessage, null);
        throw missingRunTests();
      });

      expect((await rejection(runner.runTests())).message).toBe(loadErrorStack);
    });

    it("a reload with a fixed bundle after a failed one runs normally", async () => {
      const { runner, session, script, message } = setup();
      await runner.initialize();
      script.load.mockImplementationOnce(async () => message.emit(loadErrorMessage, null));
      await expect(runner.reload("BROKEN")).rejects.toThrow(loadErrorStack);

      await runner.reload("FIXED");

      expect(session.createScript).toHaveBeenLastCalledWith("FIXED");
      await expect(runner.runTests()).resolves.toBe(summary);
    });
  });

  describe("reload", () => {
    it("requires initialize() first", async () => {
      await expect(setup().runner.reload("BUNDLE2")).rejects.toThrow(/not initialized/);
    });

    it("unloads the old script and loads the new bundle on the same session, without re-attaching or resuming", async () => {
      const { runner, device, session, script } = setup({ wasSpawned: true });
      await runner.initialize();
      device.attach.mockClear();
      device.resume.mockClear();

      await runner.reload("BUNDLE2");

      expect(script.unload).toHaveBeenCalledTimes(1);
      expect(session.createScript).toHaveBeenNthCalledWith(2, "BUNDLE2");
      expect(script.load).toHaveBeenCalledTimes(2);
      expect(device.attach).not.toHaveBeenCalled();
      expect(device.resume).not.toHaveBeenCalled();
    });

    it("clears suite results accumulated by the previous run", async () => {
      const { runner, message } = setup();
      await runner.initialize();
      message.emit({ type: "send", payload: { type: "test-suite-started", name: "s" } }, null);
      message.emit({ type: "send", payload: { type: "test-suite-finished", name: "s", result: { name: "s", status: "passed" } } }, null);
      expect(runner.suiteResults).toHaveLength(1);

      await runner.reload("BUNDLE2");
      expect(runner.suiteResults).toHaveLength(0);
    });

    it("clears a fatal error left over from the previous script", async () => {
      const { runner, destroyed } = setup();
      await runner.initialize();
      destroyed.emit();
      await expect(runner.runTests()).rejects.toThrow(/destroyed unexpectedly/);

      await runner.reload("BUNDLE2");
      await expect(runner.runTests()).resolves.toBe(summary);
    });

    it("swallows a failure to unload the previous script and still loads the new one", async () => {
      const { runner, script, session } = setup();
      await runner.initialize();
      script.unload.mockRejectedValueOnce(new Error("unload failed"));

      await expect(runner.reload("BUNDLE2")).resolves.toBeUndefined();
      expect(console.error).toHaveBeenCalled();
      expect(session.createScript).toHaveBeenNthCalledWith(2, "BUNDLE2");
    });
  });

  describe("options", () => {
    it("loads the agent into the requested runtime", async () => {
      const { runner, session } = setup({ options: { runtime: "v8" } });
      await runner.initialize();
      expect(session.createScript).toHaveBeenCalledWith("BUNDLE", { runtime: "v8" });
    });

    it("keeps a spawned target paused with `pause`, and resumes it after the run if no test did", async () => {
      const { runner, device } = setup({ wasSpawned: true, options: { pause: true } });
      await runner.initialize();
      expect(device.resume).not.toHaveBeenCalled();
      await runner.runTests();
      expect(device.resume).toHaveBeenCalledTimes(1);
    });
  });

  it("acknowledges every announced step, so the agent knows the host has it before running the step", async () => {
    const { runner, script, send } = setup();
    await runner.initialize();
    send({ type: "step-started", suite: "s", path: ["s", "t"], step: "test", timeoutMs: 5 });
    expect(script.post).not.toHaveBeenCalled(); // outside a run there is no step to acknowledge
    hangRunTests(script);
    void runner.runTests();
    send({ type: "step-started", suite: "s", path: ["s", "t"], step: "beforeEach", timeoutMs: 5 });
    send({ type: "step-started", suite: "s", path: ["s", "t"], step: "test", timeoutMs: 5 });
    expect(script.post.mock.calls).toEqual([[{ type: "step-ack" }], [{ type: "step-ack" }]]);
    await runner.dispose();
  });

  describe("fridaTest.resume()", () => {
    it("resumes a paused spawned target once and acknowledges every request", async () => {
      const { runner, device, script, send } = setup({ wasSpawned: true, options: { pause: true } });
      await runner.initialize();
      send({ type: "resume-request" });
      send({ type: "resume-request" });
      await new Promise((resolve) => setImmediate(resolve));
      expect(device.resume).toHaveBeenCalledTimes(1);
      expect(script.post).toHaveBeenCalledTimes(2);
      expect(script.post).toHaveBeenCalledWith({ type: "resume-ack" });
      await runner.runTests();
      expect(device.resume).toHaveBeenCalledTimes(1);
    });

    it("acknowledges without resuming when the target is already running", async () => {
      const { runner, device, script, send } = setup({ wasSpawned: false });
      await runner.initialize();
      send({ type: "resume-request" });
      await new Promise((resolve) => setImmediate(resolve));
      expect(device.resume).not.toHaveBeenCalled();
      expect(script.post).toHaveBeenCalledWith({ type: "resume-ack" });
    });

    it("still acknowledges when resuming fails", async () => {
      const { runner, device, script, send } = setup({ wasSpawned: true, options: { pause: true } });
      await runner.initialize();
      device.resume.mockRejectedValueOnce(new Error("nope"));
      send({ type: "resume-request" });
      await new Promise((resolve) => setImmediate(resolve));
      expect(script.post).toHaveBeenCalledWith({ type: "resume-ack" });
    });
  });

  describe("an aborted run", () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    it("reports a test whose agent thread stays blocked past its timeout, and the rest as not run", async () => {
      jest.useFakeTimers();
      const { runner, script, session, send } = setup({ options: { watchdogGraceMs: 100 } });
      await runner.initialize();
      hangRunTests(script);
      const run = runner.runTests();
      send({
        type: "run-started",
        suites: [
          { name: "a", tests: 1 },
          { name: "b", tests: 3 },
          { name: "c", tests: 2 },
        ],
      });
      send({ type: "test-suite-started", name: "a" });
      send(suiteFinished("a"));
      send({ type: "test-suite-started", name: "b" });
      send({ type: "step-started", suite: "b", path: ["b", "d", "ok"], step: "test", timeoutMs: 50 });
      send({ type: "test-finished", suite: "b", path: ["b", "d", "ok"], result: { name: "ok", status: "passed", durationMs: 1 } });
      send({ type: "step-started", suite: "b", path: ["b", "d", "loops"], step: "test", timeoutMs: 50 });

      await jest.advanceTimersByTimeAsync(149);
      expect(session.detach).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      const result = await run;

      expect(result).toMatchObject({ total: 6, passed: 2, failed: 4, skipped: 0, incomplete: 3, aborted: { reason: "timeout" } });
      const [, b, c] = result.testSuitesResults;
      expect(b.testResult?.children?.[0]).toMatchObject({
        name: "d",
        status: "failed",
        children: [
          { name: "ok", status: "passed" },
          { name: "loops", status: "failed", failureReason: "timeout" },
        ],
      });
      expect(b.testResult?.children?.[1]).toMatchObject({ name: "1 test(s) not run", failureReason: "incomplete" });
      expect(c.testResult).toMatchObject({ status: "failed", failureReason: "incomplete" });
      expect(session.detach).toHaveBeenCalled();
      expect(runner.isInitialized).toBe(false);
      expect(runner.isTargetLost).toBe(true);
      expect(runner.hasAbandonedSession).toBe(false);
      expect(runner.suiteResults.map((suite) => suite.name)).toEqual(["a", "b", "c"]);
    });

    it("kills a spawned target whose agent thread is blocked", async () => {
      jest.useFakeTimers();
      const { runner, script, device, send } = setup({ wasSpawned: true, options: { watchdogGraceMs: 10 } });
      await runner.initialize();
      hangRunTests(script);
      const run = runner.runTests();
      send({ type: "step-started", path: [], step: "beforeAll", timeoutMs: 10 });
      await jest.advanceTimersByTimeAsync(20);
      await expect(run).resolves.toMatchObject({ aborted: { reason: "timeout" } });
      expect(device.kill).toHaveBeenCalledWith(42);
    });

    it("gives up on detaching from an attached target whose agent thread is blocked, and flags the session", async () => {
      jest.useFakeTimers();
      const { runner, script, session, device, send } = setup({ options: { watchdogGraceMs: 10 } });
      await runner.initialize();
      session.detach.mockImplementationOnce(() => new Promise<void>(() => {}));
      hangRunTests(script);
      const run = runner.runTests();
      send({ type: "step-started", path: [], step: "beforeAll", timeoutMs: 10 });
      await jest.advanceTimersByTimeAsync(20 + 5000);
      await expect(run).resolves.toMatchObject({ aborted: { reason: "timeout" } });
      expect(device.kill).not.toHaveBeenCalled();
      expect(runner.hasAbandonedSession).toBe(true);
    });

    it("re-arms the watchdog for each step, so a slow run of quick steps is not aborted", async () => {
      jest.useFakeTimers();
      const { runner, script, send } = setup({ options: { watchdogGraceMs: 100 } });
      await runner.initialize();
      let finish!: (s: RunSummary) => void;
      script.exports.runTests.mockImplementationOnce(() => new Promise<RunSummary>((resolve) => (finish = resolve)));
      const run = runner.runTests();
      send({ type: "run-started", suites: [{ name: "a", tests: 3 }] });
      send({ type: "test-suite-started", name: "a" });
      for (const name of ["t1", "t2", "t3"]) {
        send({ type: "step-started", suite: "a", path: ["a", name], step: "test", timeoutMs: 50 });
        await jest.advanceTimersByTimeAsync(140);
        send({ type: "test-finished", suite: "a", path: ["a", name], result: { name, status: "passed", durationMs: 140 } });
        await jest.advanceTimersByTimeAsync(1000);
      }
      finish(summary);
      await expect(run).resolves.toBe(summary);
    });

    it("keeps watching a step across a resume request from inside it", async () => {
      jest.useFakeTimers();
      const { runner, script, send } = setup({ options: { watchdogGraceMs: 100 } });
      await runner.initialize();
      hangRunTests(script);
      const run = runner.runTests();
      send({ type: "run-started", suites: [{ name: "a", tests: 1 }] });
      send({ type: "test-suite-started", name: "a" });
      send({ type: "step-started", suite: "a", path: ["a", "t"], step: "test", timeoutMs: 50 });
      send({ type: "resume-request" });
      await jest.advanceTimersByTimeAsync(150);
      await expect(run).resolves.toMatchObject({ aborted: { reason: "timeout" } });
    });

    it("reports the running test as crashed when the target detaches, with the crash summary", async () => {
      const { runner, script, session, detached, send } = setup();
      await runner.initialize();
      hangRunTests(script);
      const run = runner.runTests();
      send({ type: "run-started", suites: [{ name: "a", tests: 2 }] });
      send({ type: "test-suite-started", name: "a" });
      send({ type: "step-started", suite: "a", path: ["a", "boom"], step: "test", timeoutMs: 5000 });
      detached.emit("process-terminated", { summary: "SIGSEGV at 0x0", report: "full report" });

      const result = await run;
      expect(result).toMatchObject({ total: 2, failed: 2, incomplete: 1, aborted: { reason: "crashed" } });
      expect(result.aborted?.message).toContain("SIGSEGV at 0x0");
      expect(result.testSuitesResults[0].testResult?.children?.[0]).toMatchObject({ name: "boom", failureReason: "crashed" });
      expect(session.detach).not.toHaveBeenCalled();
      expect(runner.isTargetLost).toBe(true);
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("full report"));
    });

    it("reports a crash when the script is destroyed and the RPC fails before the session reports the detach", async () => {
      const { runner, script, destroyed, detached, send } = setup();
      await runner.initialize();
      const rpc = hangRunTests(script);
      const run = runner.runTests();
      send({ type: "run-started", suites: [{ name: "a", tests: 1 }] });
      send({ type: "test-suite-started", name: "a" });
      send({ type: "step-started", suite: "a", path: ["a", "t"], step: "beforeEach", timeoutMs: 5000 });
      destroyed.emit();
      rpc.reject(new Error("script has been destroyed"));
      await new Promise((resolve) => setImmediate(resolve));
      detached.emit("process-terminated", null);

      const result = await run;
      expect(result.aborted).toEqual({ reason: "crashed", message: "the target detached (process-terminated)" });
      expect(result.testSuitesResults[0].testResult?.children?.[0].error?.message).toContain("beforeEach hook");
    });

    it("reports a crash without a reason when the session never reports the detach", async () => {
      jest.useFakeTimers();
      const { runner, script, destroyed, send } = setup();
      await runner.initialize();
      const rpc = hangRunTests(script);
      const run = runner.runTests();
      send({ type: "run-started", suites: [{ name: "a", tests: 1 }] });
      destroyed.emit();
      rpc.reject(new Error("script has been destroyed"));
      await jest.advanceTimersByTimeAsync(1000);
      await expect(run).resolves.toMatchObject({ aborted: { reason: "crashed" }, incomplete: 1 });
    });

    it("ignores our own detach and a detach outside of a run", async () => {
      const { runner, detached } = setup();
      await runner.initialize();
      detached.emit("process-terminated", null);
      await expect(runner.runTests()).resolves.toBe(summary);
      detached.emit("application-requested", null);
    });
  });
});
