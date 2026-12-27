import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { Device } from "frida";
import type { RunSummary, TestResult, TestSuiteResult } from "../../src/host/protocol.js";
import type { StartGuard } from "../../src/host/start-limit.js";
import { TestRunner, type TestRunnerOptions } from "../../src/host/runner.js";

type Handler = (...args: any[]) => void;

function signal() {
  const handlers: Handler[] = [];
  return { connect: (h: Handler) => void handlers.push(h), emit: (...a: unknown[]) => handlers.forEach((h) => h(...a)) };
}

const summary: RunSummary = { total: 1, passed: 1, failed: 0, skipped: 0, durationMs: 1, testSuitesResults: [] };

const loadErrorStack = "Error: boom at load\n    at <anonymous> (../../tests/loadError.test.ts:6:11)";
const loadErrorMessage = { type: "error", description: "Error: boom at load", stack: loadErrorStack };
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
    logHandler: jest.fn((_level: string, _text: string) => {}),
    exports: { runTests: jest.fn(async (_v: boolean, _o?: unknown): Promise<RunSummary> => summary) },
  };
  const session = {
    detached,
    createScript: jest.fn(async (_src: string, _options?: unknown, _cancellable?: unknown) => script),
    detach: jest.fn(async () => {}),
  };
  const device = {
    attach: jest.fn(async (_pid: number, _options?: unknown, _cancellable?: unknown) => session),
    resume: jest.fn(async (_pid: number, _cancellable?: unknown) => {}),
    kill: jest.fn(async (_pid: number) => {}),
  };
  const runner = new TestRunner(device as unknown as Device, { pid: 42, wasSpawned: opts.wasSpawned ?? false }, "BUNDLE", true, opts.options);
  const send = (payload: unknown) => message.emit({ type: "send", payload }, null);
  const defaultLogHandler = script.logHandler;
  const logs = (text: string, level = "info") => (script.logHandler as (level: string, text: string) => void)(level, text);
  return { runner, device, session, script, message, destroyed, detached, send, defaultLogHandler, logs };
}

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
    expect(device.attach).toHaveBeenCalledWith(42, undefined, undefined);
    expect(session.createScript).toHaveBeenCalledWith("BUNDLE", undefined, undefined);
    expect(script.load).toHaveBeenCalled();
    expect(device.resume).not.toHaveBeenCalled();
  });

  it("attaches with the given session options", async () => {
    const { runner, device } = setup({ options: { session: { exitMonitor: false, realm: "emulated" as never } } });
    await runner.initialize();
    expect(device.attach).toHaveBeenCalledWith(42, { exitMonitor: false, realm: "emulated" }, undefined);
  });

  it("resumes a spawned target after loading the script", async () => {
    const { runner, device } = setup({ wasSpawned: true });
    await runner.initialize();
    expect(device.resume).toHaveBeenCalledWith(42, undefined);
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

  describe("with an agent that is not trusted", () => {
    const ESC = "\u001b";

    it("escapes control characters in what the agent logs before printing it", async () => {
      const { runner, logs, defaultLogHandler } = setup();
      await runner.initialize();
      logs(`${ESC}[2Jfake PASS\r`);
      expect(defaultLogHandler).toHaveBeenCalledWith("info", "\\u001b[2Jfake PASS\\u000d");
    });

    it("escapes control characters in agent messages and in the run summary", async () => {
      const events: unknown[] = [];
      const { runner, send, script } = setup({ options: { onEvent: (event) => events.push(event) } });
      const evil = { name: `${ESC}]52;c;aGk=${ESC}\\`, status: "passed", durationMs: 1 };
      script.exports.runTests.mockResolvedValueOnce({
        ...summary,
        testSuitesResults: [{ name: evil.name, status: "passed", testResult: evil }],
      } as RunSummary);
      await runner.initialize();
      const run = runner.runTests();
      send({ type: "test-suite-started", name: evil.name });
      const result = await run;
      expect(JSON.stringify(events)).not.toContain(ESC);
      expect(JSON.stringify(result)).not.toContain(ESC);
      expect(result.testSuitesResults[0].name).toBe("\\u001b]52;c;aGk=\\u001b\\");
      expect(JSON.stringify(log.mock.calls)).not.toContain(ESC);
    });

    it("ignores a malformed message of a known type, with a warning", async () => {
      const events: unknown[] = [];
      const { runner, send } = setup({ options: { onEvent: (event) => events.push(event) } });
      await runner.initialize();
      const run = runner.runTests();
      send({ type: "test-suite-finished", name: "s", result: { name: "s", status: "passed", testResult: { name: "t", children: 7 } } });
      await run;
      expect(events).toEqual([]);
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Ignoring a malformed "test-suite-finished" message'));
    });

    it("rejects a malformed run summary", async () => {
      const { runner, script } = setup();
      script.exports.runTests.mockResolvedValueOnce({ total: "all" } as unknown as RunSummary);
      await runner.initialize();
      await expect(runner.runTests()).rejects.toThrow(/malformed run summary/);
    });

    it("escapes the message of an error the RPC call failed with", async () => {
      const { runner, script } = setup();
      script.exports.runTests.mockRejectedValueOnce(new Error(`${ESC}[31mboom`));
      await runner.initialize();
      await expect(runner.runTests()).rejects.toThrow("\\u001b[31mboom");
    });
  });

  it("requires initialize() before runTests()", async () => {
    await expect(setup().runner.runTests()).rejects.toThrow(/not initialized/);
  });

  it("runs tests via the agent export, passing verbose", async () => {
    const { runner, script } = setup();
    await runner.initialize();
    expect(await runner.runTests()).toEqual(summary);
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

  describe("a start that fails", () => {
    afterEach(() => {
      jest.useRealTimers();
    });
    const never = () => new Promise<void>(() => {});
    const givesUpOnLoading = (): StartGuard => ({
      run: async (step, start) => {
        const call = start();
        if (!step.startsWith("Loading")) return await call;
        call.catch(() => {});
        throw new Error("took too long");
      },
    });

    it("says why the target went away while a file loads, although Frida never settles the call", async () => {
      const { runner, script, detached, destroyed } = setup({ wasSpawned: true });
      script.load.mockImplementationOnce(() => {
        setImmediate(() => {
          destroyed.emit();
          detached.emit("process-terminated", { summary: "SIGSEGV at 0x0", report: "full report" });
        });
        return never();
      });
      await expect(runner.initialize()).rejects.toThrow(
        "Script was destroyed unexpectedly: the target detached (process-terminated): SIGSEGV at 0x0",
      );
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("full report"));
      expect(runner.isTargetLost).toBe(true);
    });

    it("ends the start at once when the session is lost", async () => {
      jest.useFakeTimers();
      const { runner, script, detached } = setup();
      script.load.mockImplementationOnce(() => {
        void Promise.resolve().then(() => detached.emit("connection-terminated", null));
        return never();
      });
      await expect(runner.initialize()).rejects.toThrow("the target detached (connection-terminated)");
    });

    it("waits for the reason when the call fails before the target detaches", async () => {
      const { runner, script, detached } = setup();
      script.load.mockImplementationOnce(async () => {
        setTimeout(() => detached.emit("process-terminated", null), 20);
        throw new Error("The connection is closed");
      });
      await expect(runner.initialize()).rejects.toThrow("the target detached (process-terminated)");
    });

    it("gives up when the script is destroyed and nothing else is reported", async () => {
      jest.useFakeTimers();
      const { runner, script, destroyed } = setup();
      script.load.mockImplementationOnce(() => {
        destroyed.emit();
        return never();
      });
      const failure = expect(runner.initialize()).rejects.toThrow("Script was destroyed unexpectedly");
      await jest.advanceTimersByTimeAsync(1000);
      await failure;
    });

    it("says why the target went away between the start and the run", async () => {
      const { runner, destroyed, detached } = setup();
      await runner.initialize();
      destroyed.emit();
      detached.emit("process-terminated", { summary: "SIGSEGV at 0x0" });
      await expect(runner.runTests()).rejects.toThrow("the target detached (process-terminated): SIGSEGV at 0x0");
    });

    it.each([true, false])("leaves a target whose agent is blocked while loading (spawned: %s)", async (wasSpawned) => {
      jest.useFakeTimers();
      const { runner, device, session, script } = setup({ wasSpawned });
      script.load.mockImplementationOnce(never);
      script.unload.mockImplementationOnce(never);
      session.detach.mockImplementationOnce(never);
      const failure = expect(runner.initialize("BUNDLE", givesUpOnLoading())).rejects.toThrow("took too long");
      await jest.advanceTimersByTimeAsync(10_000);
      await failure;
      expect(device.kill).toHaveBeenCalledTimes(wasSpawned ? 1 : 0);
      expect(runner.isTargetLost).toBe(true);
    });
  });

  describe("dispose", () => {
    afterEach(() => {
      jest.useRealTimers();
    });
    const never = () => new Promise<void>(() => {});

    it("resumes a spawned target that is still paused, once its agent is gone", async () => {
      const { runner, device, script, message } = setup({ wasSpawned: true });
      script.load.mockImplementationOnce(async () => message.emit(loadErrorMessage, null));
      await expect(runner.initialize()).rejects.toThrow(loadErrorStack);
      expect(device.resume).not.toHaveBeenCalled();
      await runner.dispose();
      expect(device.resume).toHaveBeenCalledTimes(1);
      expect(device.kill).not.toHaveBeenCalled();
    });

    it("kills a spawned target instead of resuming it with `kill`", async () => {
      const { runner, device } = setup({ wasSpawned: true, options: { pause: true } });
      await runner.initialize();
      await runner.dispose({ kill: true });
      expect(device.kill).toHaveBeenCalledWith(42);
      expect(device.resume).not.toHaveBeenCalled();
    });

    it("never kills or resumes an attached target", async () => {
      const { runner, device } = setup();
      await runner.initialize();
      await runner.dispose({ kill: true });
      expect(device.kill).not.toHaveBeenCalled();
      expect(device.resume).not.toHaveBeenCalled();
    });

    it("kills a spawned target whose agent can't be unloaded", async () => {
      jest.useFakeTimers();
      const { runner, device, session, script } = setup({ wasSpawned: true });
      await runner.initialize();
      script.unload.mockImplementationOnce(never);
      const disposed = runner.dispose();
      await jest.advanceTimersByTimeAsync(5000);
      await disposed;
      expect(device.kill).toHaveBeenCalledTimes(1);
      expect(session.detach).toHaveBeenCalledTimes(1);
    });

    it("gives an agent that finished its run more time to unload", async () => {
      jest.useFakeTimers();
      const { runner, device, script } = setup({ wasSpawned: true });
      await runner.initialize();
      await runner.runTests();
      script.unload.mockImplementationOnce(() => new Promise((resolve) => setTimeout(resolve, 20_000)));
      const disposed = runner.dispose();
      await jest.advanceTimersByTimeAsync(20_000);
      await disposed;
      expect(device.kill).not.toHaveBeenCalled();
    });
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
      await expect(runner.runTests()).resolves.toEqual(summary);
    });

    it("initialize() can be retried with a fixed bundle after the agent threw while loading", async () => {
      const { runner, device, session, script, message } = setup({ wasSpawned: true });
      script.load.mockImplementationOnce(async () => message.emit(loadErrorMessage, null));
      await expect(runner.initialize()).rejects.toThrow(loadErrorStack);

      await runner.initialize("FIXED");

      expect(session.createScript).toHaveBeenLastCalledWith("FIXED", undefined, undefined);
      expect(device.resume).toHaveBeenCalledTimes(1);
      expect(runner.isInitialized).toBe(true);
      await expect(runner.runTests()).resolves.toEqual(summary);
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

      expect(session.createScript).toHaveBeenLastCalledWith("FIXED", undefined, undefined);
      await expect(runner.runTests()).resolves.toEqual(summary);
    });
  });

  describe("reload", () => {
    async function reloadWithNewScript() {
      const { runner, session, destroyed: oldDestroyed } = setup();
      const { script, destroyed: newDestroyed } = setup();
      await runner.initialize();
      session.createScript.mockResolvedValueOnce(script);
      return { runner, script, oldDestroyed, newDestroyed };
    }

    it("ignores that the unloaded script is destroyed while the new one loads or runs", async () => {
      const { runner, script, oldDestroyed } = await reloadWithNewScript();
      script.load.mockImplementationOnce(async () => oldDestroyed.emit());
      await runner.reload("BUNDLE2");
      const run = runner.runTests();
      oldDestroyed.emit();
      expect(await run).toEqual(summary);
    });

    it("still throws when the new script is destroyed unexpectedly", async () => {
      const { runner, newDestroyed } = await reloadWithNewScript();
      await runner.reload("BUNDLE2");
      newDestroyed.emit();
      await expect(runner.runTests()).rejects.toThrow(/destroyed unexpectedly/);
    });

    it("rejects with the reason when the target went away since the last run, and marks it as lost", async () => {
      const { runner, session, destroyed, detached } = setup();
      await runner.initialize();
      await runner.runTests();
      destroyed.emit();
      detached.emit("process-terminated", null);
      expect(runner.isTargetLost).toBe(true);
      await expect(runner.reload("BUNDLE2")).rejects.toThrow("the target detached (process-terminated)");
      expect(session.createScript).toHaveBeenCalledTimes(1);
    });

    it("gives up on an agent that can't be unloaded", async () => {
      jest.useFakeTimers();
      try {
        const { runner, script } = setup();
        await runner.initialize();
        script.unload.mockImplementationOnce(() => new Promise<void>(() => {}));
        const failure = expect(runner.reload("BUNDLE2")).rejects.toThrow(/JavaScript thread is blocked/);
        await jest.advanceTimersByTimeAsync(5000);
        await failure;
        expect(runner.isTargetLost).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });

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
      expect(session.createScript).toHaveBeenNthCalledWith(2, "BUNDLE2", undefined, undefined);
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
      await expect(runner.runTests()).resolves.toEqual(summary);
    });

    it("swallows a failure to unload the previous script and still loads the new one", async () => {
      const { runner, script, session } = setup();
      await runner.initialize();
      script.unload.mockRejectedValueOnce(new Error("unload failed"));

      await expect(runner.reload("BUNDLE2")).resolves.toBeUndefined();
      expect(console.error).toHaveBeenCalled();
      expect(session.createScript).toHaveBeenNthCalledWith(2, "BUNDLE2", undefined, undefined);
    });
  });

  describe("options", () => {
    it("loads the agent into the requested runtime", async () => {
      const { runner, session } = setup({ options: { runtime: "v8" } });
      await runner.initialize();
      expect(session.createScript).toHaveBeenCalledWith("BUNDLE", { runtime: "v8" }, undefined);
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

    it("gives up on detaching from an attached target whose agent thread is blocked", async () => {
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
      expect(runner.isTargetLost).toBe(true);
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
      await expect(run).resolves.toEqual(summary);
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
      await expect(runner.runTests()).resolves.toEqual(summary);
      detached.emit("application-requested", null);
    });
  });

  describe("test names, locations, output and events", () => {
    const at = (line: number) => ({ file: "../../../tests/a.test.ts", line, column: 3 });
    const resolvedAt = (line: number) => ({ file: "tests/a.test.ts", line, column: 3 });
    const options = (events: unknown[] = []): TestRunnerOptions => ({ projectRoot: process.cwd(), onEvent: (event) => events.push(event) });

    it("passes the test name pattern to the agent", async () => {
      const { runner, script } = setup({ options: { testNamePattern: "ssl" } });
      await runner.initialize();
      await runner.runTests();
      expect(script.exports.runTests).toHaveBeenCalledWith(true, { acknowledgeSteps: true, testNamePattern: "ssl" });
    });

    it("passes the timeout factor to the agent, also after a reload", async () => {
      const { runner, script } = setup({ options: { timeoutFactor: 1.5 } });
      await runner.initialize();
      await runner.runTests();
      await runner.reload("BUNDLE 2");
      await runner.runTests();
      const call = [true, { acknowledgeSteps: true, timeoutFactor: 1.5 }];
      expect(script.exports.runTests.mock.calls).toEqual([call, call]);
    });

    it("still prints what the agent logs", async () => {
      const { runner, defaultLogHandler, logs } = setup();
      await runner.initialize();
      logs("loaded", "warning");
      expect(defaultLogHandler).toHaveBeenCalledWith("warning", "loaded");
    });

    it("prints suites with printSuite, and no agent log itself when printOutput is false", async () => {
      const printed: TestSuiteResult[] = [];
      const { runner, script, send, logs, defaultLogHandler } = setup({
        options: { printSuite: (suite) => printed.push(suite), printOutput: false },
      });
      await runner.initialize();
      const leaf: TestResult = { name: "t", status: "failed", durationMs: 1, error: { message: "boom" } };
      const tree: TestResult = { name: "s", status: "failed", durationMs: 2, children: [leaf] };
      script.exports.runTests.mockImplementationOnce(async () => {
        send({ type: "test-suite-started", name: "s" });
        logs("outside any test");
        send({ type: "step-started", suite: "s", path: ["s", "t"], step: "test", timeoutMs: 5 });
        logs("from the test", "warning");
        send({ type: "test-finished", suite: "s", path: ["s", "t"], result: structuredClone(leaf) });
        send({ type: "test-suite-finished", name: "s", result: { name: "s", status: "failed", testResult: structuredClone(tree) } });
        return { ...summary, passed: 0, failed: 1, testSuitesResults: [{ name: "s", status: "failed", testResult: structuredClone(tree) }] };
      });

      await runner.runTests();

      expect(defaultLogHandler).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
      expect(printed).toEqual([
        { name: "s", status: "failed", testResult: { ...tree, children: [{ ...leaf, output: [{ level: "warning", text: "from the test" }] }] } },
      ]);
    });

    it("streams a run's events, with what each test logged and where it was declared", async () => {
      const events: unknown[] = [];
      const { runner, script, send, logs } = setup({ options: options(events) });
      await runner.initialize();
      const leaf: TestResult = { name: "t", status: "passed", durationMs: 1, location: at(3) };
      const skipped: TestResult = { name: "u", status: "skipped", durationMs: 0, location: at(4) };
      const tree: TestResult = { name: "s", status: "passed", durationMs: 2, location: at(1), children: [leaf, skipped] };
      script.exports.runTests.mockImplementationOnce(async () => {
        send({ type: "run-started", suites: [{ name: "s", tests: 2 }] });
        send({ type: "test-suite-started", name: "s" });
        logs("outside any test");
        send({ type: "step-started", suite: "s", path: ["s", "t"], step: "beforeEach", timeoutMs: 5, location: at(3) });
        logs("from beforeEach");
        send({ type: "step-started", suite: "s", path: ["s", "t"], step: "test", timeoutMs: 5, location: at(3) });
        logs("from the test", "error");
        send({ type: "test-finished", suite: "s", path: ["s", "t"], result: structuredClone(leaf) });
        send({ type: "test-suite-finished", name: "s", result: { name: "s", status: "passed", testResult: structuredClone(tree) } });
        return { ...summary, total: 2, skipped: 1, testSuitesResults: [{ name: "s", status: "passed", testResult: structuredClone(tree) }] };
      });

      const result = await runner.runTests();

      const output = [
        { level: "info", text: "from beforeEach" },
        { level: "error", text: "from the test" },
      ];
      const expectedLeaf = { ...leaf, location: resolvedAt(3), output };
      expect(result.testSuitesResults[0].testResult).toEqual({
        ...tree,
        location: resolvedAt(1),
        children: [expectedLeaf, { ...skipped, location: resolvedAt(4) }],
      });
      expect(events).toEqual([
        { type: "plan", suites: [{ name: "s", tests: 2 }] },
        { type: "suite-start", name: "s" },
        { type: "output", level: "info", text: "outside any test" },
        { type: "output", level: "info", text: "from beforeEach", suite: "s", path: ["s", "t"], step: "beforeEach", location: resolvedAt(3) },
        { type: "test-start", suite: "s", path: ["s", "t"], location: resolvedAt(3) },
        { type: "output", level: "error", text: "from the test", suite: "s", path: ["s", "t"], step: "test", location: resolvedAt(3) },
        { type: "test", suite: "s", path: ["s", "t"], result: expectedLeaf },
        { type: "test", suite: "s", path: ["s", "u"], result: { ...skipped, location: resolvedAt(4) } },
        { type: "suite", result: expect.objectContaining({ name: "s" }) },
      ]);
    });

    it("keeps the output of tests with the same name apart, in run order", async () => {
      const { runner, script, send, logs } = setup({ options: options() });
      await runner.initialize();
      const leaf = (name: string): TestResult => ({ name, status: "passed", durationMs: 0 });
      script.exports.runTests.mockImplementationOnce(async () => {
        for (const text of ["first", "second"]) {
          send({ type: "step-started", suite: "s", path: ["s", "t"], step: "test", timeoutMs: 5 });
          logs(text);
          send({ type: "test-finished", suite: "s", path: ["s", "t"], result: leaf("t") });
        }
        const tree: TestResult = { name: "s", status: "passed", durationMs: 0, children: [leaf("t"), leaf("t")] };
        return { ...summary, testSuitesResults: [{ name: "s", status: "passed", testResult: tree }] };
      });
      const result = await runner.runTests();
      expect(result.testSuitesResults[0].testResult?.children?.map((child) => child.output?.[0].text)).toEqual(["first", "second"]);
    });

    it("reports the test that was running when the target died, with its output and location", async () => {
      jest.useFakeTimers();
      try {
        const events: { type: string; path?: string[]; result?: { output?: unknown; location?: unknown } }[] = [];
        const { runner, script, send, logs, detached } = setup({ options: options(events as unknown[]) });
        await runner.initialize();
        hangRunTests(script);
        const run = runner.runTests();
        send({ type: "run-started", suites: [{ name: "s", tests: 2 }] });
        send({ type: "test-suite-started", name: "s" });
        send({ type: "step-started", suite: "s", path: ["s", "t"], step: "test", timeoutMs: 5, location: at(3) });
        logs("last words");
        detached.emit("process-terminated", null);
        const result = await run;

        const crashed = result.testSuitesResults[0].testResult?.children?.[0];
        expect(crashed).toMatchObject({
          name: "t",
          failureReason: "crashed",
          location: resolvedAt(3),
          output: [{ level: "info", text: "last words" }],
        });
        const tests = events.filter((event) => event.type === "test");
        expect(tests.map((event) => event.path)).toEqual([
          ["s", "t"],
          ["s", "1 test(s) not run"],
        ]);
        expect(tests[0].result?.output).toEqual([{ level: "info", text: "last words" }]);
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
