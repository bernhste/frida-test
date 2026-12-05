import chalk from "chalk";
import { watch as fsWatch, type FSWatcher } from "node:fs";
import { type BundleAgentOptions, bundleAgent } from "./bundler.js";
import { collectTestSuitePaths } from "./collector.js";
import { logger } from "./logger.js";
import type { TestRunner } from "./runner.js";

export interface WatchHandle {
  close(): void;
}

/**
 * Watches `paths` (files or directories, recursively) and calls `onChange` once no further
 * filesystem events have arrived for `debounceMs`, coalescing a burst of events from a single
 * save (temp-file write + rename, multiple files touched, etc.) into one call.
 */
export function watchPaths(paths: string[], onChange: () => void, debounceMs: number = 200): WatchHandle {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const trigger = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      onChange();
    }, debounceMs);
  };

  const watchers: FSWatcher[] = paths.map((watchedPath) => {
    const watcher = fsWatch(watchedPath, { recursive: true }, () => trigger());
    watcher.on("error", (err) => logger.warn(`Watcher error for "${watchedPath}": ${(err as Error).message}`));
    return watcher;
  });

  return {
    close(): void {
      if (timer) clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
    },
  };
}

export interface WatchLoopOptions {
  srcPaths: string[];
  runner: TestRunner;
  bundleOptions: BundleAgentOptions;
  /** Runs the tests on the already-reloaded runner and reports the result (printing, exit code, JSON output, ...). */
  runAndReport: (runner: TestRunner) => Promise<void>;
  debounceMs?: number;
  /**
   * Called when a run was aborted in a way that leaves the target unusable (it crashed, or its agent thread is blocked);
   * the loop has stopped watching by then.
   */
  onTargetLost?: () => void;
}

export interface WatchLoop {
  stop(): Promise<void>;
}

/**
 * On every filesystem change under `srcPaths`, re-collects the test suites (so added/removed
 * files are picked up), rebundles the agent (benefiting from the bundle cache for anything
 * unchanged), reloads it into the already-attached target without re-spawning or re-attaching,
 * and re-runs. A failed cycle (e.g. a suite that throws while loading) is reported, sets a non-zero
 * exit code and keeps watching. Changes that arrive while a run is already in progress are coalesced into a single
 * follow-up run once the current one finishes, rather than queued individually.
 */
export function startWatchLoop(options: WatchLoopOptions): WatchLoop {
  const { srcPaths, runner, bundleOptions, runAndReport, debounceMs, onTargetLost } = options;
  let running = false;
  let pending = false;
  let stopped = false;
  let currentCycle: Promise<void> | undefined;

  function runCycle(): void {
    if (stopped || running) {
      if (!stopped) pending = true;
      return;
    }
    running = true;
    currentCycle = (async () => {
      try {
        do {
          pending = false;
          if (stopped) break;
          console.log(chalk.dim("\nChange detected, re-running tests..."));
          try {
            const testSuitePaths = await collectTestSuitePaths(srcPaths);
            if (testSuitePaths.length === 0) {
              logger.warn("No test suites found; skipping this run.");
              continue;
            }
            const bundle = await bundleAgent(testSuitePaths, bundleOptions);
            // If the initial load failed (e.g. a suite threw at load time) the runner is not attached
            // yet, so attach with the new bundle instead of reloading into the existing session.
            if (runner.isInitialized) {
              await runner.reload(bundle);
            } else {
              await runner.initialize(bundle);
            }
            await runAndReport(runner);
          } catch (error) {
            logger.error(`Watch run failed: ${(error as Error).message}`);
            process.exitCode = 1;
          }
          if (runner.isTargetLost) {
            logger.error(
              "The target crashed or its agent thread is blocked, so it can't run another agent: stopped watching. Restart frida-test to continue.",
            );
            stopped = true;
            handle.close();
            onTargetLost?.();
          }
        } while (pending && !stopped);
      } finally {
        running = false;
      }
    })();
  }

  const handle = watchPaths(srcPaths, runCycle, debounceMs);

  return {
    // Waits for any in-flight cycle to finish before resolving, so the caller can safely dispose
    // the runner (unload the script, detach the session) right after `stop()` returns, without
    // racing a `reload()`/`runTests()` call that's still in flight.
    async stop(): Promise<void> {
      stopped = true;
      handle.close();
      if (currentCycle) await currentCycle;
    },
  };
}
