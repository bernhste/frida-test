import path from "node:path";
import type { OutputEntry, SourceLocation, StepKind, TestResult, TestSuiteResult } from "./protocol.js";

/** Past this many lines, a test's output keeps only a note of how many more it logged. */
export const MAX_OUTPUT_ENTRIES_PER_TEST = 1000;

/** Steps whose output belongs to the test they run for. */
const TEST_STEPS: ReadonlySet<StepKind> = new Set(["test", "beforeEach", "afterEach"]);

/**
 * Turns a test file path as the agent bundle's source map names it (relative to a directory inside
 * `.frida-test-cache/`, so starting with `../`) into one relative to `cwd`. Test files always lie inside the project
 * root (frida-compile's `rootDir`), so the path without its leading `../` segments is relative to the project root.
 */
export function resolveSourceFile(file: string, projectRoot: string, cwd: string = process.cwd()): string {
  const fromRoot = file.replace(/\\/g, "/").replace(/^(?:\.\.?\/)+/, "");
  return path.relative(cwd, path.join(projectRoot, fromRoot)) || fromRoot;
}

/** `location` with its file resolved by `resolveSourceFile`. */
export function resolveLocation(location: SourceLocation, projectRoot: string, cwd?: string): SourceLocation {
  return { ...location, file: resolveSourceFile(location.file, projectRoot, cwd) };
}

/**
 * A stack frame whose location is a path as the bundle's source map names it (starting with `./` or `../`), in QuickJS
 * (`at fn (file:line:col)`) and V8 (`at fn (file:line:col)` or `at file:line:col`) form.
 */
const SOURCE_MAP_FRAME = /^(\s*at (?:.*\()?)(\.\.?[\\/][^\s()]*)(:\d+:\d+\)?\s*)$/;

/**
 * `stack` with the source-map paths of its frames resolved like test file paths (see `resolveSourceFile`), so they match
 * `location.file`. Other lines, the message's and frames without such a path (e.g. `at f (matchers.ts:51:5)`), are kept.
 */
export function resolveStack(stack: string, projectRoot: string, cwd?: string): string {
  return stack
    .split("\n")
    .map((line) =>
      line.replace(SOURCE_MAP_FRAME, (_, head: string, file: string, tail: string) => head + resolveSourceFile(file, projectRoot, cwd) + tail),
    )
    .join("\n");
}

const keyOf = (testPath: readonly string[]): string => JSON.stringify(testPath);

/**
 * Collects what each test logs (`console.*` in the test and its beforeEach/afterEach hooks, which run under the test's
 * path) and adds it to the test's results. Tests are told apart by their path; tests with the same path (same names)
 * are matched in run order.
 */
export class TestOutputCollector {
  private readonly running = new Map<string, { entries: OutputEntry[]; dropped: number }>();
  private readonly finished = new Map<string, OutputEntry[][]>();

  /** Records a line logged while `step` ran for the test at `testPath`; ignored for other steps. */
  record(step: StepKind, testPath: readonly string[], entry: OutputEntry): void {
    if (!TEST_STEPS.has(step)) return;
    const key = keyOf(testPath);
    let buffer = this.running.get(key);
    if (buffer === undefined) {
      buffer = { entries: [], dropped: 0 };
      this.running.set(key, buffer);
    }
    if (buffer.entries.length < MAX_OUTPUT_ENTRIES_PER_TEST) buffer.entries.push(entry);
    else buffer.dropped++;
  }

  /** Ends the test at `testPath`; returns its output, if it logged anything. */
  finish(testPath: readonly string[]): OutputEntry[] | undefined {
    const key = keyOf(testPath);
    const buffer = this.running.get(key);
    this.running.delete(key);
    const entries = buffer === undefined ? [] : [...buffer.entries];
    if (buffer !== undefined && buffer.dropped > 0) {
      entries.push({ level: "info", text: `… ${buffer.dropped} more line(s) not kept` });
    }
    const queue = this.finished.get(key) ?? [];
    queue.push(entries);
    this.finished.set(key, queue);
    return entries.length > 0 ? entries : undefined;
  }

  /** Ends every test still running, e.g. the one that was running when the run was aborted. */
  finishAll(): void {
    for (const key of [...this.running.keys()]) this.finish(JSON.parse(key) as string[]);
  }

  /** A fresh walk over results in run order: each call to `attach` continues where the last one stopped. */
  cursor(): OutputCursor {
    return new OutputCursor(this.finished);
  }
}

export class OutputCursor {
  private readonly taken = new Map<string, number>();

  constructor(private readonly finished: ReadonlyMap<string, OutputEntry[][]>) {}

  /** Sets `output` on the tests (leaves) of `result`, whose path starts with `parentPath`. */
  attach(result: TestResult, parentPath: readonly string[] = []): void {
    const testPath = [...parentPath, result.name];
    if (result.children !== undefined) {
      for (const child of result.children) this.attach(child, testPath);
      return;
    }
    const key = keyOf(testPath);
    const index = this.taken.get(key) ?? 0;
    const entries = this.finished.get(key)?.[index];
    if (entries === undefined) return;
    this.taken.set(key, index + 1);
    if (entries.length > 0) result.output = entries;
  }

  attachSuite(suite: TestSuiteResult): void {
    if (suite.testResult !== undefined) this.attach(suite.testResult);
  }
}

/**
 * Resolves the file of every `location` in `result` (see `resolveSourceFile`), and the paths in every error stack (see
 * `resolveStack`), in place.
 */
export function resolveLocations(result: TestResult, projectRoot: string, cwd?: string): void {
  if (result.location !== undefined) result.location = resolveLocation(result.location, projectRoot, cwd);
  if (result.error?.stack !== undefined) result.error = { ...result.error, stack: resolveStack(result.error.stack, projectRoot, cwd) };
  for (const child of result.children ?? []) resolveLocations(child, projectRoot, cwd);
}
