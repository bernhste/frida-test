import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChangeSource, watchPaths } from "../../src/host/watch.js";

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

  it("ignores its own files, node_modules and .git", async () => {
    const report = join(root, "reports", "report.json");
    for (const dir of [".frida-test-cache", "node_modules", ".git", "reports"]) await mkdir(join(root, dir));
    const onChange = jest.fn();
    const handle = watchPaths([root], onChange, 50, report);
    try {
      for (const dir of [".frida-test-cache", "node_modules", ".git"]) await writeFile(join(root, dir, "a.test.ts"), "1");
      await writeFile(report, "{}");
      await waitFor(300);
      expect(onChange).not.toHaveBeenCalled();
      await writeFile(join(root, "reports", "data.json"), "{}");
      await waitFor(300);
      expect(onChange).toHaveBeenCalledTimes(1);
    } finally {
      handle.close();
    }
  });

  it.each([true, false])("ignores a report behind a link inside the watched folder (it exists: %s)", async (exists) => {
    await mkdir(join(root, "out"));
    if (exists) await writeFile(join(root, "out", "real.json"), "{}");
    await symlink(join("out", "real.json"), join(root, "report.json"));
    const onChange = jest.fn();
    const handle = watchPaths([root], onChange, 50, join(root, "report.json"));
    try {
      await writeFile(join(root, "report.json"), "{ }");
      await waitFor(300);
      expect(onChange).not.toHaveBeenCalled();
    } finally {
      handle.close();
    }
  });

  it("watches a folder inside of an ignored one when it is given", async () => {
    const dir = join(root, "node_modules", "pkg");
    await mkdir(dir, { recursive: true });
    const onChange = jest.fn();
    const handle = watchPaths([dir], onChange, 50);
    try {
      await writeFile(join(dir, "a.test.ts"), "1");
      await waitFor(300);
      expect(onChange).toHaveBeenCalledTimes(1);
    } finally {
      handle.close();
    }
  });

  it("follows a single file that is replaced, and ignores its neighbours", async () => {
    const file = join(root, "a.test.ts");
    await writeFile(file, "1");
    const onChange = jest.fn();
    const handle = watchPaths([file], onChange, 50);
    try {
      for (let save = 1; save <= 3; save++) {
        await writeFile(join(root, "a.tmp"), String(save));
        await waitFor(150);
        expect(onChange).toHaveBeenCalledTimes(save - 1);
        await rename(join(root, "a.tmp"), file);
        await waitFor(150);
        expect(onChange).toHaveBeenCalledTimes(save);
      }
    } finally {
      handle.close();
    }
  });

  it("sees a change of the file that a symbolic link points to", async () => {
    await mkdir(join(root, "real"));
    await writeFile(join(root, "real", "a.test.ts"), "1");
    await symlink(join(root, "real", "a.test.ts"), join(root, "link.test.ts"));
    const onChange = jest.fn();
    const handle = watchPaths([join(root, "link.test.ts")], onChange, 50);
    try {
      await writeFile(join(root, "real", "a.test.ts"), "2");
      await waitFor(300);
      expect(onChange).toHaveBeenCalledTimes(1);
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

describe("ChangeSource", () => {
  it("keeps a change that comes while nobody listens, and reports it once", async () => {
    const changes = new ChangeSource([root], { debounceMs: 20 });
    try {
      await writeFile(join(root, "a.test.ts"), "1");
      await waitFor(150);
      await changes.next();
      const onChange = jest.fn();
      changes.listen(onChange);
      expect(onChange).not.toHaveBeenCalled();
      await writeFile(join(root, "a.test.ts"), "2");
      await waitFor(150);
      expect(onChange).toHaveBeenCalledTimes(1);
    } finally {
      changes.close();
    }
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

    const runner = {
      isInitialized: true,
      reload: jest.fn(async (_bundle: string, _start?: unknown) => {}),
      resumePausedTarget: jest.fn(async () => {}),
    };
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
      expect(runner.reload).toHaveBeenCalledWith("BUNDLE2", undefined);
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

    const runner = {
      isInitialized: true,
      reload: jest.fn(async (_bundle: string, _start?: unknown) => {}),
      resumePausedTarget: jest.fn(async () => {}),
    };
    let resolveFirstRun: () => void = () => {};
    let callCount = 0;
    const runAndReport = jest.fn(() => {
      callCount++;
      // Block only the first run so stop() doesn't hang on the coalesced follow-up.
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
      await waitFor(100);

      await writeFile(join(root, "a.test.ts"), "3");
      await waitFor(50);
      await writeFile(join(root, "a.test.ts"), "4");
      await waitFor(100);

      expect(runAndReport).toHaveBeenCalledTimes(1);
      resolveFirstRun();
      await waitFor(300);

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
    const runner = {
      isInitialized: true,
      reload: jest.fn(async (_bundle: string, _start?: unknown) => {}),
      resumePausedTarget: jest.fn(async () => {}),
    };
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
      resumePausedTarget: jest.fn(async () => {}),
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
      initialize: jest.fn(async (_bundle: string, _start?: unknown) => {}),
      reload: jest.fn(async (_bundle: string, _start?: unknown) => {}),
    };
    const runAndReport = jest.fn(async () => {});

    const loop = startWatchLoop({ srcPaths: [root], runner: runner as never, bundleOptions: {}, runAndReport, debounceMs: 20 });

    try {
      await writeFile(join(root, "a.test.ts"), "2");
      await waitFor(300);

      expect(runner.initialize).toHaveBeenCalledWith("BUNDLE2", undefined);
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
    const runner = { isInitialized: true, isTargetLost: false, reload: jest.fn(async (_bundle: string, _start?: unknown) => {}) };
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

  describe("around a cycle", () => {
    async function change(options: { reload?: () => Promise<void>; signal?: AbortSignal } = {}) {
      jest.resetModules();
      jest.doMock("../../src/host/bundler.js", () => ({ bundleAgent: async () => "BUNDLE2" }));
      jest.doMock("../../src/host/collector.js", () => ({ collectTestSuitePaths: async () => [join(root, "a.test.ts")] }));
      const { startWatchLoop } = require("../../src/host/watch.js") as typeof import("../../src/host/watch.js");
      const calls: string[] = [];
      const runner = {
        isInitialized: true,
        reload: async () => {
          calls.push("reload");
          await options.reload?.();
        },
        resumePausedTarget: async () => void calls.push("resume"),
      };
      const loop = startWatchLoop({
        srcPaths: [root],
        runner: runner as never,
        bundleOptions: {},
        runAndReport: async () => void calls.push("run"),
        beforeRun: async () => void calls.push("beforeRun"),
        debounceMs: 20,
        ...(options.signal !== undefined && { signal: options.signal }),
      });
      try {
        await writeFile(join(root, "a.test.ts"), "2");
        await waitFor(300);
      } finally {
        await loop.stop();
        jest.dontMock("../../src/host/bundler.js");
        jest.dontMock("../../src/host/collector.js");
      }
      return calls;
    }

    it("prepares each run before it starts, e.g. removes the earlier report", async () => {
      expect(await change()).toEqual(["beforeRun", "reload", "run"]);
    });

    it("resumes a paused target after a cycle that failed", async () => {
      expect(await change({ reload: () => Promise.reject(new Error("boom")) })).toEqual(["beforeRun", "reload", "resume"]);
    });

    it("reports nothing about a cycle that ended because of an interruption", async () => {
      const interruption = new AbortController();
      const reload = async () => {
        interruption.abort(new Error("Interrupted"));
        throw new Error("Interrupted");
      };
      expect(await change({ reload, signal: interruption.signal })).toEqual(["beforeRun", "reload"]);
      expect(console.error).not.toHaveBeenCalled();
    });
  });
});
