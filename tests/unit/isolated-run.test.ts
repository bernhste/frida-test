import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { Device } from "frida";
import type { BundleAgentOptions } from "../../src/host/bundler.js";
import type { IsolatedRun as IsolatedRunType } from "../../src/host/isolated-run.js";
import type { RunSummary, TestSuiteResult } from "../../src/host/protocol.js";
import type { RunEvent } from "../../src/host/runner.js";
import { StartLimit } from "../../src/host/start-limit.js";

const signal = () => ({ connect: () => {} });

beforeEach(() => {
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.dontMock("../../src/host/bundler.js");
});

type BundleAgent = (files: string[], options: BundleAgentOptions) => Promise<string>;

function setup(files: string[]) {
  jest.resetModules();
  const bundleAgent = jest.fn<BundleAgent>(async ([file]) => file);
  jest.doMock("../../src/host/bundler.js", () => ({ bundleAgent, getProjectRoot: () => process.cwd() }));
  const { IsolatedRun } = require("../../src/host/isolated-run.js") as { IsolatedRun: typeof IsolatedRunType };

  const alive = new Set<number>();
  let nextPid = 1;
  const spawn = jest.fn(async () => {
    const pid = nextPid++;
    alive.add(pid);
    return pid;
  });
  const runTests = jest.fn(async (file: string): Promise<RunSummary> => {
    const testSuitesResults: TestSuiteResult[] = [{ name: `suite of ${file}`, status: "passed" }];
    return { total: 1, passed: 1, failed: 0, skipped: 0, durationMs: 1, testSuitesResults };
  });
  const createScript = async (file: string) => ({
    message: signal(),
    destroyed: signal(),
    load: async () => {},
    unload: async () => {},
    post: () => {},
    logHandler: () => {},
    exports: { runTests: () => runTests(file) },
  });
  const device = {
    spawn,
    attach: async () => ({ detached: signal(), createScript, detach: async () => {} }),
    resume: async () => {},
    kill: jest.fn(async (pid: number) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      alive.delete(pid);
    }),
  };
  const events: RunEvent[] = [];
  const timeLimit = new AbortController();
  const interruption = new AbortController();
  const isolated = new IsolatedRun({
    device: device as unknown as Device,
    target: { file: "app" },
    spawn: {},
    testSuitePaths: files,
    bundle: {},
    runner: { onEvent: (event) => events.push(event), printSuite: () => {} },
    verbose: false,
    limitStart: (abort) => new StartLimit(60, abort, () => ({ cancel: () => {} }) as never),
    waitBeforeTests: async () => {},
  });
  const run = () => isolated.run(timeLimit.signal, interruption.signal);
  const suites = (summary: RunSummary) => summary.testSuitesResults.map(({ name, testResult }) => [name, testResult?.failureReason]);
  return { isolated, run, runTests, bundleAgent, spawn, device, alive, events, timeLimit, interruption, suites };
}

const never = () => new Promise<never>(() => {});

describe("IsolatedRun", () => {
  it("runs each file in a target of its own and kills it", async () => {
    const { run, spawn, alive } = setup(["a.test.ts", "b.test.ts"]);
    const summary = await run();
    expect(summary).toMatchObject({ total: 2, passed: 2, failed: 0 });
    expect(summary).not.toHaveProperty("aborted");
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(alive.size).toBe(0);
  });

  it("compiles only the next file while a file runs", async () => {
    const { run, runTests, bundleAgent } = setup(["a.test.ts", "b.test.ts", "c.test.ts"]);
    const runNow = runTests.getMockImplementation()!;
    const compiled: string[][] = [];
    runTests.mockImplementation(async (file) => {
      compiled.push(bundleAgent.mock.calls.map(([[path]]) => path));
      return await runNow(file);
    });
    expect((await run()).testSuitesResults.map(({ name }) => name)).toEqual(["suite of a.test.ts", "suite of b.test.ts", "suite of c.test.ts"]);
    expect(compiled).toEqual([
      ["a.test.ts", "b.test.ts"],
      ["a.test.ts", "b.test.ts", "c.test.ts"],
      ["a.test.ts", "b.test.ts", "c.test.ts"],
    ]);
  });

  it("fails only the file that doesn't compile, and prints the output of the compiler when it is the turn of that file", async () => {
    const { run, runTests, bundleAgent, suites } = setup(["a.test.ts", "b.test.ts", "c.test.ts"]);
    const printed: string[] = [];
    jest.spyOn(process.stderr, "write").mockImplementation((text) => printed.push(String(text)) > 0);
    const runNow = runTests.getMockImplementation()!;
    runTests.mockImplementation(async (file) => {
      printed.push(`ran ${file}`);
      return await runNow(file);
    });
    bundleAgent.mockImplementation(async ([file], { printCompilerOutput }) => {
      if (file !== "b.test.ts") return file;
      printCompilerOutput!("error in b");
      throw new Error("frida-compile failed");
    });
    const summary = await run();
    expect(summary).toMatchObject({ total: 3, passed: 2, failed: 1 });
    expect(suites(summary).map(([name]) => name)).toEqual(["suite of a.test.ts", "b.test.ts", "suite of c.test.ts"]);
    expect(printed.filter((text) => text !== "")).toEqual(["ran a.test.ts", "error in b", "ran c.test.ts"]);
  });

  it("waits for the file that still compiles when it is stopped", async () => {
    const { isolated, run, runTests, bundleAgent, interruption } = setup(["a.test.ts", "b.test.ts"]);
    let compiled = false;
    bundleAgent.mockImplementation(async ([file]) => {
      if (file === "b.test.ts") {
        await new Promise((resolve) => setTimeout(resolve, 50));
        compiled = true;
      }
      return file;
    });
    runTests.mockImplementationOnce(() => {
      interruption.abort(new Error("Interrupted"));
      return never();
    });
    await expect(run()).rejects.toThrow("Interrupted");
    expect(compiled).toBe(false);
    await isolated.stop();
    expect(compiled).toBe(true);
  });

  it("goes on with the next file after one that didn't start", async () => {
    const { run, spawn } = setup(["a.test.ts", "b.test.ts"]);
    spawn.mockRejectedValueOnce(new Error("unable to spawn"));
    const summary = await run();
    expect(summary).toMatchObject({ total: 2, passed: 1, failed: 1 });
    expect(summary.testSuitesResults[0].testResult?.error?.message).toBe("unable to spawn");
  });

  it("keeps the results when the time limit fires in a test, and reports the other files as not run", async () => {
    const { run, runTests, spawn, alive, timeLimit, events, suites } = setup(["a.test.ts", "b.test.ts", "c.test.ts"]);
    runTests.mockImplementation(async (file) => {
      if (file === "a.test.ts")
        return { total: 1, passed: 1, failed: 0, skipped: 0, durationMs: 1, testSuitesResults: [{ name: "a", status: "passed" }] };
      timeLimit.abort(new Error("timed out"));
      return await never();
    });
    const summary = await run();
    expect(suites(summary)).toEqual([
      ["a", undefined],
      ["(run did not start)", "timeout"],
      ["c.test.ts", "incomplete"],
    ]);
    expect(summary).toMatchObject({ total: 3, passed: 1, failed: 2, incomplete: 1, aborted: { reason: "timeout", message: "timed out" } });
    expect(events.filter(({ type }) => type === "test")).toHaveLength(2);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(alive.size).toBe(0);
  });

  it("reports a file as not run when the time limit fires while its target is spawned, and kills that target", async () => {
    const { run, spawn, alive, timeLimit, suites } = setup(["a.test.ts"]);
    const spawnNow = spawn.getMockImplementation()!;
    spawn.mockImplementationOnce(async () => {
      timeLimit.abort(new Error("timed out"));
      await new Promise((resolve) => setTimeout(resolve, 20));
      return await spawnNow();
    });
    const summary = await run();
    expect(suites(summary)).toEqual([["a.test.ts", "incomplete"]]);
    expect(summary).toMatchObject({ total: 1, failed: 1, incomplete: 1, aborted: { reason: "timeout" } });
    expect(alive.size).toBe(0);
  });

  it("isn't aborted by a time limit that fires once every file is done", async () => {
    const { run, device, timeLimit } = setup(["a.test.ts"]);
    device.kill.mockImplementationOnce(async () => timeLimit.abort(new Error("timed out")));
    const summary = await run();
    expect(summary).toMatchObject({ passed: 1, failed: 0 });
    expect(summary).not.toHaveProperty("aborted");
  });

  it("names the time limit as the reason, also after a file whose target crashed", async () => {
    const { run, runTests, timeLimit } = setup(["a.test.ts", "b.test.ts"]);
    runTests.mockImplementationOnce(async () => ({
      total: 1,
      passed: 0,
      failed: 1,
      skipped: 0,
      durationMs: 1,
      testSuitesResults: [{ name: "a", status: "failed" }],
      aborted: { reason: "crashed", message: "gone" },
    }));
    runTests.mockImplementationOnce(() => {
      timeLimit.abort(new Error("timed out"));
      return never();
    });
    expect((await run()).aborted).toEqual({ reason: "timeout", message: "timed out" });
  });

  it.each(["spawn", "test", "kill"])("leaves no target behind when it is interrupted during the %s", async (moment) => {
    const { isolated, run, runTests, spawn, device, alive, interruption } = setup(["a.test.ts", "b.test.ts"]);
    const interrupt = () => interruption.abort(new Error("Interrupted"));
    const spawnNow = spawn.getMockImplementation()!;
    const killNow = device.kill.getMockImplementation()!;
    if (moment === "spawn") {
      spawn.mockImplementationOnce(async () => {
        interrupt();
        await new Promise((resolve) => setTimeout(resolve, 20));
        return await spawnNow();
      });
    } else if (moment === "test") {
      runTests.mockImplementationOnce(() => {
        interrupt();
        return never();
      });
    } else {
      device.kill.mockImplementationOnce(async (pid) => {
        interrupt();
        await killNow(pid);
      });
    }
    run().catch(() => {});
    await new Promise<void>((resolve) => interruption.signal.addEventListener("abort", () => resolve()));
    await isolated.stop();
    expect(alive.size).toBe(0);
    expect(spawn).toHaveBeenCalledTimes(1);
  });
});
