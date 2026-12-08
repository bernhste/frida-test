import path from "node:path";
import type { OutputEntry, SourceLocation, StepKind, TestResult, TestSuiteResult } from "./protocol.js";

export const MAX_OUTPUT_ENTRIES_PER_TEST = 1000;

const TEST_STEPS: ReadonlySet<StepKind> = new Set(["test", "beforeEach", "afterEach"]);

// Bundle source maps emit paths relative to .frida-test-cache/<tmp>/; stripping leading ../ yields a projectRoot-relative path.
export function resolveSourceFile(file: string, projectRoot: string, cwd: string = process.cwd()): string {
  const fromRoot = file.replace(/\\/g, "/").replace(/^(?:\.\.?\/)+/, "");
  return path.relative(cwd, path.join(projectRoot, fromRoot)) || fromRoot;
}

export function resolveLocation(location: SourceLocation, projectRoot: string, cwd?: string): SourceLocation {
  return { ...location, file: resolveSourceFile(location.file, projectRoot, cwd) };
}

const SOURCE_MAP_FRAME = /^(\s*at (?:.*\()?)(\.\.?[\\/][^\s()]*)(:\d+:\d+\)?\s*)$/;

export function resolveStack(stack: string, projectRoot: string, cwd?: string): string {
  return stack
    .split("\n")
    .map((line) =>
      line.replace(SOURCE_MAP_FRAME, (_, head: string, file: string, tail: string) => head + resolveSourceFile(file, projectRoot, cwd) + tail),
    )
    .join("\n");
}

const keyOf = (testPath: readonly string[]): string => JSON.stringify(testPath);

export class TestOutputCollector {
  private readonly running = new Map<string, { entries: OutputEntry[]; dropped: number }>();
  private readonly finished = new Map<string, OutputEntry[][]>();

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

  finishAll(): void {
    for (const key of [...this.running.keys()]) this.finish(JSON.parse(key) as string[]);
  }

  cursor(): OutputCursor {
    return new OutputCursor(this.finished);
  }
}

export class OutputCursor {
  private readonly taken = new Map<string, number>();

  constructor(private readonly finished: ReadonlyMap<string, OutputEntry[][]>) {}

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

export function resolveLocations(result: TestResult, projectRoot: string, cwd?: string): void {
  if (result.location !== undefined) result.location = resolveLocation(result.location, projectRoot, cwd);
  if (result.error?.stack !== undefined) result.error = { ...result.error, stack: resolveStack(result.error.stack, projectRoot, cwd) };
  for (const child of result.children ?? []) resolveLocations(child, projectRoot, cwd);
}
