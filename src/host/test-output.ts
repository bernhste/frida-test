import path from "node:path";
import { CallbackErrors, withCallbackErrors } from "./callback-errors.js";
import type { OutputEntry, SourceLocation, StepKind, TestError, TestResult, TestSuiteResult } from "./protocol.js";
import { didRun } from "./result-tree.js";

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

interface Step {
  step: StepKind;
  path: readonly string[];
  location?: SourceLocation;
}

interface TestRecord {
  output: OutputEntry[];
  droppedOutput: number;
  errors?: CallbackErrors;
}

type HookKind = "beforeAll" | "afterAll";
const HOOKS: readonly HookKind[] = ["beforeAll", "afterAll"];

// The hooks of one describe(), or of the top level, whose path is empty.
interface HookRecord {
  location?: SourceLocation;
  started: Set<StepKind>;
  errors: Partial<Record<HookKind, CallbackErrors>>;
}

const OUTSIDE_OF_TESTS = "(outside of a test)";

const isSamePlace = (a: SourceLocation | undefined, b: SourceLocation | undefined): boolean =>
  a === undefined || b === undefined || (a.file === b.file && a.line === b.line && a.column === b.column);

function attachRecord(result: TestResult, { output, errors }: TestRecord): void {
  if (output.length > 0) result.output = output;
  if (errors !== undefined) fail(result, errors);
}

function fail(result: TestResult, errors: CallbackErrors): void {
  result.status = "failed";
  result.error = withCallbackErrors(result.error, errors);
}

export class TestOutputCollector {
  private readonly running = new Map<string, TestRecord>();
  private readonly finished = new Map<string, TestRecord[]>();
  private readonly hooks = new Map<string, HookRecord[]>();
  private readonly errors: { name: string; errors: CallbackErrors }[] = [];
  private outside?: CallbackErrors;
  private lastStep?: Step;

  startStep(step: Step): void {
    const { lastStep } = this;
    this.lastStep = step;
    if (TEST_STEPS.has(step.step)) return;
    const key = keyOf(step.path);
    const records = this.hooks.get(key) ?? [];
    this.hooks.set(key, records);
    const last = records.at(-1);
    const isNextHook = lastStep?.step === step.step && keyOf(lastStep.path) === key;
    const endsLast = step.step === "afterAll" && last?.started.has("afterAll") === false;
    if (last !== undefined && isSamePlace(last.location, step.location) && (isNextHook || endsLast)) last.started.add(step.step);
    else records.push({ location: step.location, started: new Set([step.step]), errors: {} });
  }

  record(step: StepKind, testPath: readonly string[], entry: OutputEntry): void {
    if (!TEST_STEPS.has(step)) return;
    const test = this.runningTest(testPath);
    if (test.output.length < MAX_OUTPUT_ENTRIES_PER_TEST) test.output.push(entry);
    else test.droppedOutput++;
  }

  recordError(step: Step | undefined, error: TestError): void {
    if (step === undefined) {
      this.outside ??= this.newErrors(OUTSIDE_OF_TESTS);
      this.outside.add(error);
      return;
    }
    if (TEST_STEPS.has(step.step)) {
      const test = this.runningTest(step.path);
      test.errors ??= this.newErrors(step.path.join(" \u203a "));
      test.errors.add(error);
      return;
    }
    const hook = step.step as HookKind;
    const record = this.hooks.get(keyOf(step.path))!.at(-1)!;
    record.errors[hook] ??= this.newErrors([...step.path, `${hook} hook`].join(" \u203a "));
    record.errors[hook].add(error);
  }

  finish(testPath: readonly string[], result?: TestResult): void {
    const key = keyOf(testPath);
    const test = this.running.get(key) ?? { output: [], droppedOutput: 0 };
    this.running.delete(key);
    if (test.droppedOutput > 0) test.output.push({ level: "info", text: `… ${test.droppedOutput} more line(s) not kept` });
    const queue = this.finished.get(key) ?? [];
    queue.push(test);
    this.finished.set(key, queue);
    if (result !== undefined) attachRecord(result, test);
  }

  finishAll(): void {
    for (const key of [...this.running.keys()]) this.finish(JSON.parse(key) as string[]);
  }

  cursor(): OutputCursor {
    return new OutputCursor(this.finished, this.hooks, this.errors);
  }

  private runningTest(testPath: readonly string[]): TestRecord {
    const key = keyOf(testPath);
    const test = this.running.get(key) ?? { output: [], droppedOutput: 0 };
    this.running.set(key, test);
    return test;
  }

  private newErrors(name: string): CallbackErrors {
    const errors = new CallbackErrors();
    this.errors.push({ name, errors });
    return errors;
  }
}

export class OutputCursor {
  private readonly taken = new Map<string, number>();
  private readonly takenHooks = new Set<HookRecord>();
  private readonly attached = new Set<CallbackErrors>();

  constructor(
    private readonly finished: ReadonlyMap<string, TestRecord[]>,
    private readonly hooks: ReadonlyMap<string, HookRecord[]>,
    private readonly errors: readonly { name: string; errors: CallbackErrors }[],
  ) {}

  // Returns whether an error of a callback made the result fail.
  attach(result: TestResult, parentPath: readonly string[] = []): boolean {
    const path = [...parentPath, result.name];
    if (result.children === undefined) return didRun(result) && this.attachToTest(result, keyOf(path));
    let failed = false;
    for (const child of result.children) failed = this.attach(child, path) || failed;
    if (result.status !== "skipped") failed = this.attachToDescribe(result, result.children, keyOf(path)) || failed;
    if (failed) result.status = "failed";
    return failed;
  }

  attachSuite(suite: TestSuiteResult): void {
    const { testResult } = suite;
    if (testResult === undefined) return;
    let failed = this.attach(testResult);
    for (const { errors, location } of this.hooks.get(keyOf([])) ?? []) {
      for (const hook of HOOKS) {
        const hookErrors = errors[hook];
        const isItsSuite = suite.name === `${hook} hook` || suite.name === `${hook} hook of ${location?.file}`;
        if (!isItsSuite || testResult.children !== undefined || hookErrors === undefined || this.attached.has(hookErrors)) continue;
        this.attached.add(hookErrors);
        fail(testResult, hookErrors);
        failed = true;
      }
    }
    if (failed) suite.status = "failed";
  }

  // Suites for the errors that belong to no result of the suites that were attached so far.
  unattachedErrors(): TestSuiteResult[] {
    return this.errors
      .filter(({ errors }) => !this.attached.has(errors))
      .map(({ name, errors }) => {
        const testResult: TestResult = { name, status: "failed", durationMs: 0 };
        fail(testResult, errors);
        return { name, status: "failed", testResult };
      });
  }

  private attachToTest(result: TestResult, key: string): boolean {
    const index = this.taken.get(key) ?? 0;
    const record = this.finished.get(key)?.[index];
    if (record === undefined) return false;
    this.taken.set(key, index + 1);
    attachRecord(result, record);
    if (record.errors === undefined) return false;
    this.attached.add(record.errors);
    return true;
  }

  private attachToDescribe(result: TestResult, children: TestResult[], key: string): boolean {
    const record = this.hooks.get(key)?.find((hooks) => !this.takenHooks.has(hooks) && isSamePlace(hooks.location, result.location));
    if (record === undefined) return false;
    this.takenHooks.add(record);
    for (const hook of HOOKS) {
      const errors = record.errors[hook];
      if (errors === undefined) continue;
      const name = `${hook} hook`;
      let failedHook = children.find((child) => child.name === name && child.children === undefined && child.status === "failed");
      if (failedHook === undefined) {
        failedHook = { name, status: "failed", durationMs: 0 };
        if (hook === "beforeAll") children.unshift(failedHook);
        else children.push(failedHook);
      }
      fail(failedHook, errors);
      this.attached.add(errors);
    }
    return HOOKS.some((hook) => record.errors[hook] !== undefined);
  }
}

export function resolveLocations(result: TestResult, projectRoot: string, cwd?: string): void {
  if (result.location !== undefined) result.location = resolveLocation(result.location, projectRoot, cwd);
  if (result.error?.stack !== undefined) result.error = { ...result.error, stack: resolveStack(result.error.stack, projectRoot, cwd) };
  for (const child of result.children ?? []) resolveLocations(child, projectRoot, cwd);
}
