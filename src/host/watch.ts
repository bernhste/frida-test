import chalk from "chalk";
import { watch as fsWatch, readlinkSync, realpathSync, statSync, type FSWatcher } from "node:fs";
import path from "node:path";
import { type BundleAgentOptions, bundleAgent } from "./bundler.js";
import { collectTestSuitePaths } from "./collector.js";
import { logger } from "./logger.js";
import type { TestRunner } from "./runner.js";
import type { StartGuard } from "./start-limit.js";

export interface WatchHandle {
  close(): void;
}

const IGNORED_DIR_NAMES = new Set([".frida-test-cache", "node_modules", ".git"]);

type ChangeFilter = (filename: string) => boolean;

function realPathOf(file: string): string {
  try {
    return path.join(realpathSync(path.dirname(file)), path.basename(file));
  } catch {
    return path.resolve(file);
  }
}

// Writing to a link changes the file it points to, which may not exist yet.
function pathsOfFile(file: string): ReadonlySet<string> {
  const paths = new Set<string>();
  for (let next = realPathOf(file); !paths.has(next);) {
    paths.add(next);
    try {
      next = realPathOf(path.resolve(path.dirname(next), readlinkSync(next)));
    } catch {
      break;
    }
  }
  return paths;
}

function watchDirectory(dir: string, recursive: boolean, isWatched: ChangeFilter, onEvent: () => void): FSWatcher {
  const watcher = fsWatch(dir, { recursive }, (_event, filename) => {
    if (filename === null || isWatched(filename)) onEvent();
  });
  watcher.on("error", (err) => logger.warn(`Watcher error for "${dir}": ${(err as Error).message}`));
  return watcher;
}

function watchPath(watchedPath: string, ignoredFiles: ReadonlySet<string>, onEvent: () => void): FSWatcher[] {
  const realPath = realpathSync(watchedPath);
  if (statSync(realPath).isDirectory()) {
    const isWatched: ChangeFilter = (filename) =>
      !filename.split(path.sep).some((name) => IGNORED_DIR_NAMES.has(name)) && !ignoredFiles.has(path.join(realPath, filename));
    return [watchDirectory(watchedPath, true, isWatched, onEvent)];
  }
  // A watcher of the file itself is lost once an editor replaces the file, and one of a link's folder misses changes of its target.
  return [...new Set([path.resolve(watchedPath), realPath])].map((file) =>
    watchDirectory(path.dirname(file), false, (filename) => filename === path.basename(file), onEvent),
  );
}

export function watchPaths(paths: string[], onChange: () => void, debounceMs: number = 200, ignoredFile?: string): WatchHandle {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const trigger = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      onChange();
    }, debounceMs);
  };

  const ignoredFiles = ignoredFile === undefined ? new Set<string>() : pathsOfFile(ignoredFile);
  const watchers = paths.flatMap((watchedPath) => watchPath(watchedPath, ignoredFiles, trigger));

  return {
    close(): void {
      if (timer) clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
    },
  };
}

// Keeps a change that comes while nobody listens, e.g. during the first run.
export class ChangeSource {
  private readonly handle: WatchHandle;
  private missed = false;
  private listener?: () => void;

  constructor(paths: string[], options: { debounceMs?: number; ignoredFile?: string } = {}) {
    this.handle = watchPaths(
      paths,
      () => {
        if (this.listener === undefined) this.missed = true;
        else this.listener();
      },
      options.debounceMs,
      options.ignoredFile,
    );
  }

  listen(listener: () => void): void {
    this.listener = listener;
    if (!this.missed) return;
    this.missed = false;
    listener();
  }

  async next(): Promise<void> {
    await new Promise<void>((resolve) => this.listen(resolve));
    this.listener = undefined;
  }

  close(): void {
    this.handle.close();
  }
}

export interface WatchLoopOptions {
  srcPaths: string[];
  runner: TestRunner;
  bundleOptions: BundleAgentOptions;
  runAndReport: (runner: TestRunner) => Promise<void>;
  debounceMs?: number;
  changes?: ChangeSource;
  beforeRun?: () => Promise<void>;
  limitStart?: () => StartGuard;
  signal?: AbortSignal;
  onTargetLost?: () => void;
}

export interface WatchLoop {
  stop(): Promise<void>;
}

export function startWatchLoop(options: WatchLoopOptions): WatchLoop {
  const { srcPaths, runner, bundleOptions, runAndReport, debounceMs, beforeRun, limitStart, signal, onTargetLost } = options;
  const changes = options.changes ?? new ChangeSource(srcPaths, { debounceMs });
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
            await beforeRun?.();
            const testSuitePaths = await collectTestSuitePaths(srcPaths);
            if (testSuitePaths.length === 0) {
              logger.warn("No test suites found; skipping this run.");
              continue;
            }
            const bundle = await bundleAgent(testSuitePaths, bundleOptions);
            if (runner.isInitialized) {
              await runner.reload(bundle, limitStart?.());
            } else {
              await runner.initialize(bundle, limitStart?.());
            }
            await runAndReport(runner);
          } catch (error) {
            if (signal?.aborted) break;
            logger.error(`Watch run failed: ${(error as Error).message}`);
            process.exitCode = 1;
            await runner.resumePausedTarget();
          }
          if (runner.isTargetLost) {
            logger.error(
              "The target crashed or its agent thread is blocked, so it can't run another agent: stopped watching. Restart frida-test to continue.",
            );
            stopped = true;
            changes.close();
            onTargetLost?.();
          }
        } while (pending && !stopped);
      } finally {
        running = false;
      }
    })();
  }

  changes.listen(runCycle);

  return {
    async stop(): Promise<void> {
      stopped = true;
      changes.close();
      if (currentCycle) await currentCycle;
    },
  };
}
