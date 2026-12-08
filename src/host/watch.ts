import chalk from "chalk";
import { watch as fsWatch, type FSWatcher } from "node:fs";
import { type BundleAgentOptions, bundleAgent } from "./bundler.js";
import { collectTestSuitePaths } from "./collector.js";
import { logger } from "./logger.js";
import type { TestRunner } from "./runner.js";

export interface WatchHandle {
  close(): void;
}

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
  runAndReport: (runner: TestRunner) => Promise<void>;
  debounceMs?: number;
  onTargetLost?: () => void;
}

export interface WatchLoop {
  stop(): Promise<void>;
}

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
    async stop(): Promise<void> {
      stopped = true;
      handle.close();
      if (currentCycle) await currentCycle;
    },
  };
}
