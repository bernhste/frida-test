import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { Device } from "frida";
import type { RunSummary } from "../../src/host/protocol.js";
import { TestRunner } from "../../src/host/runner.js";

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

function setup(opts: { wasSpawned?: boolean } = {}) {
  const message = signal();
  const destroyed = signal();
  const script = {
    message,
    destroyed,
    load: jest.fn(async () => {}),
    unload: jest.fn(async () => {}),
    exports: { runTests: jest.fn(async (_v: boolean) => summary) },
  };
  const session = {
    createScript: jest.fn(async (_src: string) => script),
    detach: jest.fn(async () => {}),
  };
  const device = { attach: jest.fn(async (_pid: number) => session), resume: jest.fn(async (_pid: number) => {}) };
  const runner = new TestRunner(device as unknown as Device, { pid: 42, wasSpawned: opts.wasSpawned ?? false }, "BUNDLE", true);
  return { runner, device, session, script, message, destroyed };
}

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
    expect(script.exports.runTests).toHaveBeenCalledWith(true);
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
});
