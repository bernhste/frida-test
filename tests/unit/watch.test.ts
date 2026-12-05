import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { watchPaths } from "../../src/host/watch.js";

function waitFor(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let root: string;
let savedExitCode: typeof process.exitCode;

beforeEach(async () => {
  savedExitCode = process.exitCode;
  root = await mkdtemp(join(tmpdir(), "watch-"));
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  // a failed watch cycle sets a non-zero exit code; don't let it fail the Jest run
  process.exitCode = savedExitCode;
  jest.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

describe("watchPaths", () => {
  it("coalesces a burst of writes within the debounce window into a single call", async () => {
    const onChange = jest.fn();
    const handle = watchPaths([root], onChange, 50);
    try {
      await writeFile(join(root, "a.test.ts"), "1");
      await writeFile(join(root, "a.test.ts"), "2");
      await writeFile(join(root, "a.test.ts"), "3");
      await waitFor(300);
      expect(onChange).toHaveBeenCalledTimes(1);
    } finally {
      handle.close();
    }
  });

  it("detects a new file added in a nested directory", async () => {
    const onChange = jest.fn();
    const handle = watchPaths([root], onChange, 50);
    try {
      await mkdir(join(root, "sub"), { recursive: true });
      await writeFile(join(root, "sub", "b.test.ts"), "x");
      await waitFor(300);
      expect(onChange).toHaveBeenCalled();
    } finally {
      handle.close();
    }
  });

  it("stops reporting changes after close()", async () => {
    const onChange = jest.fn();
    const handle = watchPaths([root], onChange, 50);
    handle.close();
    await writeFile(join(root, "a.test.ts"), "1");
    await waitFor(300);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("startWatchLoop", () => {
  it("re-collects, rebundles, reloads and re-runs on a change", async () => {
    jest.resetModules();
    const bundleAgent = jest.fn(async () => "BUNDLE2");
    const collectTestSuitePaths = jest.fn(async (paths: string[]) => [join(paths[0], "a.test.ts")]);
    jest.doMock("../../src/host/bundler.js", () => ({ bundleAgent }));
    jest.doMock("../../src/host/collector.js", () => ({ collectTestSuitePaths }));
    const { startWatchLoop } = require("../../src/host/watch.js") as typeof import("../../src/host/watch.js");

    await writeFile(join(root, "a.test.ts"), "1");

    const runner = { isInitialized: true, reload: jest.fn(async (_bundle: string) => {}) };
    const runAndReport = jest.fn(async () => {});

    const loop = startWatchLoop({
      srcPaths: [root],
      runner: runner as never,
      bundleOptions: {},
      runAndReport,
      debounceMs: 20,
    });

    try {
      await writeFile(join(root, "a.test.ts"), "2");
      await waitFor(400);

      expect(collectTestSuitePaths).toHaveBeenCalledWith([root]);
      expect(bundleAgent).toHaveBeenCalled();
      expect(runner.reload).toHaveBeenCalledWith("BUNDLE2");
      expect(runAndReport).toHaveBeenCalledTimes(1);
    } finally {
      await loop.stop();
      jest.dontMock("../../src/host/bundler.js");
      jest.dontMock("../../src/host/collector.js");
    }
  });

  it("coalesces changes that arrive while a run is already in progress into one follow-up run", async () => {
    jest.resetModules();
    const bundleAgent = jest.fn(async () => "BUNDLE");
    const collectTestSuitePaths = jest.fn(async (paths: string[]) => [join(paths[0], "a.test.ts")]);
    jest.doMock("../../src/host/bundler.js", () => ({ bundleAgent }));
    jest.doMock("../../src/host/collector.js", () => ({ collectTestSuitePaths }));
    const { startWatchLoop } = require("../../src/host/watch.js") as typeof import("../../src/host/watch.js");

    await writeFile(join(root, "a.test.ts"), "1");

    const runner = { isInitialized: true, reload: jest.fn(async (_bundle: string) => {}) };
    let resolveFirstRun: () => void = () => {};
    let callCount = 0;
    const runAndReport = jest.fn(() => {
      callCount++;
      // only the first call blocks (to simulate "a run in progress"); any coalesced follow-up
      // run resolves immediately so stop() (which now waits for an in-flight cycle) can return.
      return callCount === 1 ? new Promise<void>((resolve) => (resolveFirstRun = resolve)) : Promise.resolve();
    });

    const loop = startWatchLoop({
      srcPaths: [root],
      runner: runner as never,
      bundleOptions: {},
      runAndReport,
      debounceMs: 20,
    });

    try {
      await writeFile(join(root, "a.test.ts"), "2");
      await waitFor(100); // let the first cycle start and block inside runAndReport

      // two more changes arrive while the first run is still in progress
      await writeFile(join(root, "a.test.ts"), "3");
      await waitFor(50);
      await writeFile(join(root, "a.test.ts"), "4");
      await waitFor(100);

      expect(runAndReport).toHaveBeenCalledTimes(1); // still only the first run so far
      resolveFirstRun();
      await waitFor(300);

      // exactly one follow-up run, not one per coalesced change
      expect(runAndReport).toHaveBeenCalledTimes(2);
    } finally {
      await loop.stop();
      jest.dontMock("../../src/host/bundler.js");
      jest.dontMock("../../src/host/collector.js");
    }
  });

  it("reports an error from a failed cycle and keeps watching", async () => {
    jest.resetModules();
    const bundleAgent = jest.fn(async () => {
      throw new Error("compile failed");
    });
    const collectTestSuitePaths = jest.fn(async (paths: string[]) => [join(paths[0], "a.test.ts")]);
    jest.doMock("../../src/host/bundler.js", () => ({ bundleAgent }));
    jest.doMock("../../src/host/collector.js", () => ({ collectTestSuitePaths }));
    const { startWatchLoop } = require("../../src/host/watch.js") as typeof import("../../src/host/watch.js");

    await writeFile(join(root, "a.test.ts"), "1");
    const runner = { isInitialized: true, reload: jest.fn(async (_bundle: string) => {}) };
    const runAndReport = jest.fn(async () => {});

    const loop = startWatchLoop({ srcPaths: [root], runner: runner as never, bundleOptions: {}, runAndReport, debounceMs: 20 });

    try {
      await writeFile(join(root, "a.test.ts"), "2");
      await waitFor(300);

      expect(runner.reload).not.toHaveBeenCalled();
      expect(console.error).toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
    } finally {
      await loop.stop();
      jest.dontMock("../../src/host/bundler.js");
      jest.dontMock("../../src/host/collector.js");
    }
  });

  it("reports an agent that throws while reloading with its own error, and runs again on the next change", async () => {
    jest.resetModules();
    const bundleAgent = jest.fn(async () => "BUNDLE2");
    const collectTestSuitePaths = jest.fn(async (paths: string[]) => [join(paths[0], "a.test.ts")]);
    jest.doMock("../../src/host/bundler.js", () => ({ bundleAgent }));
    jest.doMock("../../src/host/collector.js", () => ({ collectTestSuitePaths }));
    const { startWatchLoop } = require("../../src/host/watch.js") as typeof import("../../src/host/watch.js");

    await writeFile(join(root, "a.test.ts"), "1");
    const loadError = new Error("Error: boom at load\n    at <anonymous> (a.test.ts:1:7)");
    const runner = {
      isInitialized: true,
      reload: jest.fn<(bundle: string) => Promise<void>>().mockRejectedValueOnce(loadError).mockResolvedValue(undefined),
    };
    const runAndReport = jest.fn(async () => {});

    const loop = startWatchLoop({ srcPaths: [root], runner: runner as never, bundleOptions: {}, runAndReport, debounceMs: 20 });

    try {
      await writeFile(join(root, "a.test.ts"), "2");
      await waitFor(300);

      expect(runAndReport).not.toHaveBeenCalled();
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("boom at load\n    at <anonymous> (a.test.ts:1:7)"));
      expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining("unable to find method"));
      expect(process.exitCode).toBe(1);

      await writeFile(join(root, "a.test.ts"), "3");
      await waitFor(300);

      expect(runner.reload).toHaveBeenCalledTimes(2);
      expect(runAndReport).toHaveBeenCalledTimes(1);
    } finally {
      await loop.stop();
      jest.dontMock("../../src/host/bundler.js");
      jest.dontMock("../../src/host/collector.js");
    }
  });

  it("initializes the runner instead of reloading when the first load failed", async () => {
    jest.resetModules();
    const bundleAgent = jest.fn(async () => "BUNDLE2");
    const collectTestSuitePaths = jest.fn(async (paths: string[]) => [join(paths[0], "a.test.ts")]);
    jest.doMock("../../src/host/bundler.js", () => ({ bundleAgent }));
    jest.doMock("../../src/host/collector.js", () => ({ collectTestSuitePaths }));
    const { startWatchLoop } = require("../../src/host/watch.js") as typeof import("../../src/host/watch.js");

    await writeFile(join(root, "a.test.ts"), "1");
    const runner = {
      isInitialized: false,
      initialize: jest.fn(async (_bundle: string) => {}),
      reload: jest.fn(async (_bundle: string) => {}),
    };
    const runAndReport = jest.fn(async () => {});

    const loop = startWatchLoop({ srcPaths: [root], runner: runner as never, bundleOptions: {}, runAndReport, debounceMs: 20 });

    try {
      await writeFile(join(root, "a.test.ts"), "2");
      await waitFor(300);

      expect(runner.initialize).toHaveBeenCalledWith("BUNDLE2");
      expect(runner.reload).not.toHaveBeenCalled();
      expect(runAndReport).toHaveBeenCalledTimes(1);
    } finally {
      await loop.stop();
      jest.dontMock("../../src/host/bundler.js");
      jest.dontMock("../../src/host/collector.js");
    }
  });

  it("stops watching once a run leaves the target unusable", async () => {
    jest.resetModules();
    const bundleAgent = jest.fn(async () => "BUNDLE2");
    const collectTestSuitePaths = jest.fn(async (paths: string[]) => [join(paths[0], "a.test.ts")]);
    jest.doMock("../../src/host/bundler.js", () => ({ bundleAgent }));
    jest.doMock("../../src/host/collector.js", () => ({ collectTestSuitePaths }));
    const { startWatchLoop } = require("../../src/host/watch.js") as typeof import("../../src/host/watch.js");

    await writeFile(join(root, "a.test.ts"), "1");
    const runner = { isInitialized: true, isTargetLost: false, reload: jest.fn(async (_bundle: string) => {}) };
    const runAndReport = jest.fn(async () => {
      runner.isTargetLost = true;
    });
    const onTargetLost = jest.fn();

    const loop = startWatchLoop({ srcPaths: [root], runner: runner as never, bundleOptions: {}, runAndReport, debounceMs: 20, onTargetLost });

    try {
      await writeFile(join(root, "a.test.ts"), "2");
      await waitFor(300);
      expect(onTargetLost).toHaveBeenCalledTimes(1);

      await writeFile(join(root, "a.test.ts"), "3");
      await waitFor(300);
      expect(runAndReport).toHaveBeenCalledTimes(1);
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("stopped watching"));
    } finally {
      await loop.stop();
      jest.dontMock("../../src/host/bundler.js");
      jest.dontMock("../../src/host/collector.js");
    }
  });
});
