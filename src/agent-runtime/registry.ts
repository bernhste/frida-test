import type {
  AgentMessage,
  FailureReason,
  HostMessage,
  PlannedSuite,
  RunOptions,
  RunSummary,
  SourceLocation,
  StepKind,
  TestError,
  TestResult,
  TestStatus,
  TestSuiteResult,
} from "frida-test/protocol.js";
import { describeThrown, formatValue } from "./format.js";
import { AssertionError } from "./matchers.js";

// Declared locally so consumers of globals.d.ts don't need @types/frida-gum installed.
declare function recv(type: string, callback: (message: unknown) => void): unknown;
declare function setTimeout(callback: () => void, delay: number): unknown;
declare function clearTimeout(id: unknown): void;

export type TestFn = () => void | Promise<void>;
export type HookFn = () => void | Promise<void>;

type NodeKind = "describe" | "it";
type NodeMode = "skip" | "only";

const DEFAULT_TEST_TIMEOUT_MS = 5000;
// The largest delay that the timers of the agent and the host's watchdog both support.
const MAX_TIMER_MS = 2 ** 31 - 1;

// Kept from before the test files load, as a test can replace Date.now.
const now = Date.now;

// The clock of the target can be set back during a run.
function elapsedSince(start: number): number {
  return Math.max(0, now() - start);
}

export interface DescribeFn {
  (name: string, fn: TestFn): void;
  skip(name: string, fn: TestFn): void;
  only(name: string, fn: TestFn): void;
}

export interface ItFn {
  (name: string, fn: TestFn, timeoutMs?: number): void;
  skip(name: string, fn: TestFn, timeoutMs?: number): void;
  only(name: string, fn: TestFn, timeoutMs?: number): void;
}

interface TestSuiteNode {
  kind: NodeKind;
  name: string;
  fn: TestFn;
  mode?: NodeMode;
  timeoutMs?: number;
  children?: TestSuiteNode[];
  hooks?: HooksBag;
  expandError?: TestError;
  subtreeHasOnly?: boolean;
  matchesFilter?: boolean;
  location?: SourceLocation;
}

interface HooksBag {
  beforeEach: HookFn[];
  afterEach: HookFn[];
  beforeAll: HookFn[];
  afterAll: HookFn[];
}

interface EachHooks {
  beforeEach: HookFn[];
  afterEach: HookFn[];
}

function createHooksBag(): HooksBag {
  return { beforeEach: [], afterEach: [], beforeAll: [], afterAll: [] };
}

interface Frame {
  children: TestSuiteNode[];
  hooks: HooksBag;
}

export const registry: TestSuiteNode[] = [];
const rootHooks: HooksBag = createHooksBag();
const stack: Frame[] = [{ children: registry, hooks: rootHooks }];

function currentFrame(): Frame {
  return stack[stack.length - 1];
}

function registerNode(kind: NodeKind, name: string, fn: TestFn, mode?: NodeMode, timeoutMs?: number): void {
  const node: TestSuiteNode = { kind, name: nameText(name), fn, mode, timeoutMs, location: callerLocation() };
  if (typeof fn !== "function") {
    node.fn = failWith(`${kind}(${JSON.stringify(node.name)}) needs a function as its second argument, but got ${formatValue(fn)}`);
  } else if (safely(() => Number.isNaN(effectiveTimeoutMs(timeoutMs))) !== false) {
    node.fn = failWith(`${kind}(${JSON.stringify(node.name)}) needs a number of milliseconds as its timeout, but got ${formatValue(timeoutMs)}`);
    node.timeoutMs = undefined;
  }
  currentFrame().children.push(node);
}

function registerHook(kind: keyof HooksBag, fn: HookFn): void {
  const hook = typeof fn === "function" ? fn : failWith(`${kind}() needs a function, but got ${formatValue(fn)}`);
  currentFrame().hooks[kind].push(hook);
}

// The error is created here so that its stack names the line that registers the test or hook.
function failWith(message: string): () => never {
  const error = new Error(message);
  return () => {
    throw error;
  };
}

// The types only allow strings, but untyped code can pass anything.
function nameText(name: unknown): string {
  if (typeof name === "string") return name;
  if (typeof name !== "function") return describeThrown(name);
  const functionName = safely(() => name.name);
  return typeof functionName === "string" && functionName !== "" ? functionName : formatValue(name);
}

function safely<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

const STACK_FRAME_LOCATION = /([^\s()]+):(\d+):(\d+)\)?$/;
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

// Innermost *.test.* frame so helpers in non-test files report the test's call site.
function callerLocation(): SourceLocation | undefined {
  const stack = new Error().stack;
  if (stack === undefined) return undefined;
  for (const frame of stack.split("\n")) {
    const match = STACK_FRAME_LOCATION.exec(frame.trim());
    if (match !== null && TEST_FILE.test(match[1])) {
      return { file: match[1], line: Number(match[2]), column: Number(match[3]) };
    }
  }
  return undefined;
}

function located(result: TestResult, node: TestSuiteNode): TestResult {
  return node.location === undefined ? result : { ...result, location: node.location };
}

const describeImpl = ((name: string, fn: TestFn): void => registerNode("describe", name, fn)) as DescribeFn;
describeImpl.skip = (name: string, fn: TestFn): void => registerNode("describe", name, fn, "skip");
describeImpl.only = (name: string, fn: TestFn): void => registerNode("describe", name, fn, "only");
export const describe: DescribeFn = describeImpl;

const itImpl = ((name: string, fn: TestFn, timeoutMs?: number): void => registerNode("it", name, fn, undefined, timeoutMs)) as ItFn;
itImpl.skip = (name: string, fn: TestFn, timeoutMs?: number): void => registerNode("it", name, fn, "skip", timeoutMs);
itImpl.only = (name: string, fn: TestFn, timeoutMs?: number): void => registerNode("it", name, fn, "only", timeoutMs);
export const it: ItFn = itImpl;
export const test: ItFn = itImpl;

export const beforeEach = (fn: HookFn): void => registerHook("beforeEach", fn);
export const afterEach = (fn: HookFn): void => registerHook("afterEach", fn);
export const beforeAll = (fn: HookFn): void => registerHook("beforeAll", fn);
export const afterAll = (fn: HookFn): void => registerHook("afterAll", fn);

// GumJS on V8 exposes Error.stack as a boxed String object; unwrap via prototype in case toString was overridden.
function stringOrUndefined(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  return safely(() => (value instanceof String ? String.prototype.valueOf.call(value) : undefined));
}

function isInstance<T>(value: unknown, type: abstract new (...args: never[]) => T): value is T {
  return safely(() => value instanceof type) === true;
}

// A test can throw anything, also a value that throws again when it is read.
function serializeError(err: unknown): TestError {
  if (!isInstance(err, Error)) return { message: describeThrown(err) };
  const message = safely(() => String(err.message)) ?? describeThrown(err);
  const stack = stringOrUndefined(safely(() => err.stack));
  if (isInstance(err, AssertionError) && err.expected !== undefined && err.actual !== undefined) {
    return { message, stack, matcher: err.matcher, expected: err.expected, actual: err.actual };
  }
  return { message, stack };
}

class TimeoutError extends Error {}

interface Failure {
  error: TestError;
  failureReason?: FailureReason;
}

function toFailure(err: unknown): Failure {
  const error = serializeError(err);
  return isInstance(err, TimeoutError) ? { error, failureReason: "timeout" } : { error };
}

let emitMessage: (message: AgentMessage) => void = () => {};
let currentSuite: string | undefined;
let acknowledgeSteps = false;
let timeoutFactor = 1;

const STEP_ACK: HostMessage["type"] = "step-ack";

// Wait for step-ack before running so a crash right after cannot lose the step-started message.
async function announceStep(step: StepKind, path: string[], timeoutMs: number, location?: SourceLocation): Promise<void> {
  const message: AgentMessage = {
    type: "step-started",
    ...(currentSuite !== undefined && { suite: currentSuite }),
    path,
    step,
    timeoutMs,
    ...(location !== undefined && { location }),
  };
  if (!acknowledgeSteps) {
    emitMessage(message);
    return;
  }
  const acknowledged = new Promise<void>((resolve) => {
    recv(STEP_ACK, () => resolve());
  });
  emitMessage(message);
  await acknowledged;
}

function effectiveTimeoutMs(timeoutMs: number = DEFAULT_TEST_TIMEOUT_MS): number {
  return Math.min(Math.max(Math.round(timeoutMs * timeoutFactor), 1), MAX_TIMER_MS);
}

function withTimeout<T>(fn: () => T | Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
    Promise.resolve()
      .then(fn)
      .then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (err: unknown) => {
          clearTimeout(timer);
          reject(err);
        },
      );
  });
}

async function runSetupHooks(hooks: HookFn[], step: StepKind, path: string[], location?: SourceLocation): Promise<Failure | undefined> {
  const timeoutMs = effectiveTimeoutMs();
  for (const hook of hooks) {
    try {
      await announceStep(step, path, timeoutMs, location);
      await withTimeout(hook, timeoutMs, "Hook");
    } catch (err) {
      return toFailure(err);
    }
  }
  return undefined;
}

async function runTeardownHooks(hooks: HookFn[], step: StepKind, path: string[], location?: SourceLocation): Promise<Failure | undefined> {
  let firstFailure: Failure | undefined;
  const timeoutMs = effectiveTimeoutMs();
  for (const hook of hooks) {
    try {
      await announceStep(step, path, timeoutMs, location);
      await withTimeout(hook, timeoutMs, "Hook");
    } catch (err) {
      firstFailure ??= toFailure(err);
    }
  }
  return firstFailure;
}

interface Counts {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
}

const ZERO_COUNTS: Counts = { total: 0, passed: 0, failed: 0, skipped: 0 };

function addCounts(a: Counts, b: Counts): Counts {
  return { total: a.total + b.total, passed: a.passed + b.passed, failed: a.failed + b.failed, skipped: a.skipped + b.skipped };
}

let expandLock: Promise<void> = Promise.resolve();

function withExpandLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = expandLock.then(fn, fn);
  expandLock = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function expand(node: TestSuiteNode): Promise<{ children: TestSuiteNode[]; hooks: HooksBag; error?: TestError }> {
  return withExpandLock(async () => {
    const frame: Frame = { children: [], hooks: createHooksBag() };
    stack.push(frame);
    try {
      await node.fn();
      return { children: frame.children, hooks: frame.hooks };
    } catch (err) {
      return { children: frame.children, hooks: frame.hooks, error: serializeError(err) };
    } finally {
      stack.pop();
    }
  });
}

// Expand all describe blocks up front so .only in later siblings is visible before anything runs.
async function collectAll(nodes: TestSuiteNode[]): Promise<void> {
  for (const node of nodes) {
    if (node.kind !== "describe") continue;
    const { children, hooks, error } = await expand(node);
    node.children = children;
    node.hooks = hooks;
    node.expandError = error;
    await collectAll(children);
  }
}

// An .only counts if a test runs because of it: one that .skip disables must not skip the rest of the run.
function markSubtreeHasOnly(nodes: TestSuiteNode[], ancestorOnly: boolean = false): boolean {
  let found = false;
  for (const node of nodes) {
    const only = ancestorOnly || node.mode === "only";
    const runs = node.kind === "it" || node.expandError !== undefined;
    const hasOnly = node.mode !== "skip" && ((only && runs) || markSubtreeHasOnly(node.children ?? [], only));
    node.subtreeHasOnly = hasOnly;
    found ||= hasOnly;
  }
  return found;
}

function markMatchingFilter(nodes: TestSuiteNode[], pattern: RegExp, parentPath: string[]): boolean {
  let anyMatch = false;
  for (const node of nodes) {
    const path = [...parentPath, node.name];
    const matches = node.kind === "it" ? pattern.test(path.join(" ")) : markMatchingFilter(node.children ?? [], pattern, path);
    node.matchesFilter = matches;
    anyMatch ||= matches;
  }
  return anyMatch;
}

function clearMatchesFilter(node: TestSuiteNode): void {
  node.matchesFilter = undefined;
  (node.children ?? []).forEach(clearMatchesFilter);
}

interface RunCtx {
  anyOnly: boolean;
  ancestorSkipped: boolean;
  ancestorOnly: boolean;
}

function isExplicitlySkipped(node: TestSuiteNode, ctx: RunCtx): boolean {
  return ctx.ancestorSkipped || node.mode === "skip";
}

function isNodeSkipped(node: TestSuiteNode, ctx: RunCtx): boolean {
  if (isExplicitlySkipped(node, ctx) || node.matchesFilter === false) return true;
  if (!ctx.anyOnly) return false;

  const onlyHere = ctx.ancestorOnly || node.mode === "only";
  if (node.kind === "it") return !onlyHere;
  return !onlyHere && !(node.subtreeHasOnly ?? false);
}

function childRunCtx(node: TestSuiteNode, ctx: RunCtx): RunCtx {
  return {
    anyOnly: ctx.anyOnly,
    ancestorSkipped: isExplicitlySkipped(node, ctx),
    ancestorOnly: ctx.ancestorOnly || node.mode === "only",
  };
}

// The filter or an .only elsewhere can't tell which tests a describe() that threw would have had, so it fails.
function buildSkippedResult(node: TestSuiteNode, ctx: RunCtx): { result: TestResult; counts: Counts } {
  if (node.kind === "it") {
    return { result: located({ name: node.name, status: "skipped", durationMs: 0 }, node), counts: { total: 1, passed: 0, failed: 0, skipped: 1 } };
  }
  if (node.expandError && !isExplicitlySkipped(node, ctx)) {
    const { result, counts } = buildFailedSuite(node, { error: node.expandError }, 0);
    return { result: located(result, node), counts };
  }

  const children: TestResult[] = [];
  let counts = ZERO_COUNTS;
  for (const child of node.children ?? []) {
    const childRun = buildSkippedResult(child, childRunCtx(node, ctx));
    children.push(childRun.result);
    counts = addCounts(counts, childRun.counts);
  }
  const status: TestStatus = counts.failed > 0 ? "failed" : "skipped";
  return { result: located({ name: node.name, status, durationMs: 0, children }, node), counts };
}

function failedChildren(node: TestSuiteNode, nodes: TestSuiteNode[]): TestResult[] {
  return nodes.map((child) =>
    located(
      { name: child.name, status: "failed", durationMs: 0, error: { message: `parent suite "${node.name}" failed before this test could run` } },
      child,
    ),
  );
}

function buildFailedSuite(node: TestSuiteNode, failure: Failure, durationMs: number): { result: TestResult; counts: Counts } {
  const children = failedChildren(node, node.children ?? []);
  // Count an empty failed suite as 1 failure so it isn't reported as 0 failed.
  const failedCount = Math.max(1, children.length);
  return {
    result: { name: node.name, status: "failed", durationMs, ...failure, children },
    counts: { total: failedCount, passed: 0, failed: failedCount, skipped: 0 },
  };
}

async function runTestSuiteNode(
  node: TestSuiteNode,
  parentHooks: EachHooks,
  ctx: RunCtx,
  parentPath: string[],
): Promise<{ result: TestResult; counts: Counts }> {
  const run = await runNode(node, parentHooks, ctx, parentPath);
  return { result: located(run.result, node), counts: run.counts };
}

async function runNode(
  node: TestSuiteNode,
  parentHooks: EachHooks,
  ctx: RunCtx,
  parentPath: string[],
): Promise<{ result: TestResult; counts: Counts }> {
  const start = now();
  const path = [...parentPath, node.name];

  if (node.kind === "describe") {
    const nodes = node.children ?? [];
    const hooks = node.hooks ?? createHooksBag();

    if (node.expandError) {
      return buildFailedSuite(node, { error: node.expandError }, elapsedSince(start));
    }

    if (isNodeSkipped(node, ctx)) {
      return buildSkippedResult(node, ctx);
    }

    const combinedHooks: EachHooks = {
      beforeEach: [...parentHooks.beforeEach, ...hooks.beforeEach],
      afterEach: [...hooks.afterEach, ...parentHooks.afterEach],
    };

    const beforeAllFailure = await runSetupHooks(hooks.beforeAll, "beforeAll", path, node.location);
    if (beforeAllFailure) {
      await runTeardownHooks(hooks.afterAll, "afterAll", path, node.location);
      return buildFailedSuite(node, beforeAllFailure, elapsedSince(start));
    }

    const children: TestResult[] = [];
    let counts = ZERO_COUNTS;
    for (const child of nodes) {
      const childRun = await runTestSuiteNode(child, combinedHooks, childRunCtx(node, ctx), path);
      children.push(childRun.result);
      counts = addCounts(counts, childRun.counts);
    }

    const afterAllFailure = await runTeardownHooks(hooks.afterAll, "afterAll", path, node.location);
    if (afterAllFailure) {
      children.push({ name: "afterAll hook", status: "failed", durationMs: 0, ...afterAllFailure });
      counts = addCounts(counts, { total: 1, passed: 0, failed: 1, skipped: 0 });
    }

    const status: TestStatus = counts.failed > 0 ? "failed" : "passed";
    const result: TestResult = { name: node.name, status, durationMs: elapsedSince(start), children };
    return { result, counts };
  }

  if (isNodeSkipped(node, ctx)) {
    return buildSkippedResult(node, ctx);
  }

  const beforeEachFailure = await runSetupHooks(parentHooks.beforeEach, "beforeEach", path, node.location);
  let result: TestResult;
  let counts: Counts;
  if (beforeEachFailure) {
    result = { name: node.name, status: "failed", durationMs: 0, ...beforeEachFailure };
    counts = { total: 1, passed: 0, failed: 1, skipped: 0 };
  } else {
    const timeoutMs = effectiveTimeoutMs(node.timeoutMs);
    try {
      await announceStep("test", path, timeoutMs, node.location);
      await withTimeout(node.fn, timeoutMs, `Test "${node.name}"`);
      result = { name: node.name, status: "passed", durationMs: 0 };
      counts = { total: 1, passed: 1, failed: 0, skipped: 0 };
    } catch (err) {
      result = { name: node.name, status: "failed", durationMs: 0, ...toFailure(err) };
      counts = { total: 1, passed: 0, failed: 1, skipped: 0 };
    }
  }

  const afterEachFailure = await runTeardownHooks(parentHooks.afterEach, "afterEach", path, node.location);
  if (afterEachFailure && result.status === "passed") {
    result = { ...result, status: "failed", ...afterEachFailure };
    counts = { total: 1, passed: 0, failed: 1, skipped: 0 };
  }

  result = located({ ...result, durationMs: elapsedSince(start) }, node);
  if (currentSuite !== undefined) {
    emitMessage({ type: "test-finished", suite: currentSuite, path, result });
  }
  return { result, counts };
}

function countTests(node: TestSuiteNode): number {
  if (node.kind === "it") return 1;
  return (node.children ?? []).reduce((sum, child) => sum + countTests(child), 0);
}

export async function runTests(
  nodes: TestSuiteNode[],
  emit: (message: AgentMessage) => void,
  _verbose: boolean = false,
  options: RunOptions = {},
): Promise<RunSummary> {
  emitMessage = emit;
  currentSuite = undefined;
  acknowledgeSteps = options.acknowledgeSteps === true;
  timeoutFactor = options.timeoutFactor ?? 1;
  try {
    return await runAll(nodes, emit, options.testNamePattern);
  } finally {
    emitMessage = () => {};
    currentSuite = undefined;
    acknowledgeSteps = false;
    timeoutFactor = 1;
  }
}

async function runAll(nodes: TestSuiteNode[], emit: (message: AgentMessage) => void, testNamePattern: string | undefined): Promise<RunSummary> {
  const start = now();

  await collectAll(nodes);
  const anyOnly = markSubtreeHasOnly(nodes);
  // Recompute on every run since --watch reuses the registry across runs.
  if (testNamePattern === undefined) {
    nodes.forEach(clearMatchesFilter);
  } else {
    markMatchingFilter(nodes, new RegExp(testNamePattern, "i"), []);
  }
  const rootCtx: RunCtx = { anyOnly, ancestorSkipped: false, ancestorOnly: false };

  const plan: PlannedSuite[] = nodes.map((node) => ({ name: node.name, tests: countTests(node) }));
  emit({ type: "run-started", suites: plan });

  const beforeAllFailure = await runSetupHooks(rootHooks.beforeAll, "beforeAll", []);
  if (beforeAllFailure) {
    const testSuitesResults: TestSuiteResult[] = nodes.map((node) => {
      emit({ type: "test-suite-started", name: node.name });
      const testResult: TestResult = { name: node.name, status: "failed", durationMs: 0, ...beforeAllFailure };
      const suiteResult: TestSuiteResult = { name: node.name, testResult, status: "failed" };
      emit({ type: "test-suite-finished", name: node.name, result: suiteResult });
      return suiteResult;
    });
    await runTeardownHooks(rootHooks.afterAll, "afterAll", []);
    return { total: nodes.length, passed: 0, failed: nodes.length, skipped: 0, durationMs: elapsedSince(start), testSuitesResults };
  }

  const parentHooks: EachHooks = { beforeEach: rootHooks.beforeEach, afterEach: rootHooks.afterEach };

  const testSuitesResults: TestSuiteResult[] = [];
  let counts = ZERO_COUNTS;

  for (const node of nodes) {
    emit({ type: "test-suite-started", name: node.name });
    currentSuite = node.name;
    try {
      const { result: testResult, counts: nodeCounts } = await runTestSuiteNode(node, parentHooks, rootCtx, []);
      const suiteResult: TestSuiteResult = { name: node.name, testResult, status: testResult.status };
      emit({ type: "test-suite-finished", name: node.name, result: suiteResult });
      testSuitesResults.push(suiteResult);
      counts = addCounts(counts, nodeCounts);
    } catch (err) {
      const error = serializeError(err);
      const suiteResult: TestSuiteResult = {
        name: node.name,
        testResult: { name: node.name, status: "failed", durationMs: 0, error },
        status: "failed",
      };
      emit({ type: "test-suite-finished", name: node.name, result: suiteResult });
      testSuitesResults.push(suiteResult);
      counts = addCounts(counts, { total: 1, passed: 0, failed: 1, skipped: 0 });
    } finally {
      currentSuite = undefined;
    }
  }

  const afterAllFailure = await runTeardownHooks(rootHooks.afterAll, "afterAll", []);
  if (afterAllFailure) {
    testSuitesResults.push({
      name: "afterAll hook",
      status: "failed",
      testResult: { name: "afterAll hook", status: "failed", durationMs: 0, ...afterAllFailure },
    });
    counts = addCounts(counts, { total: 1, passed: 0, failed: 1, skipped: 0 });
  }

  return { ...counts, durationMs: elapsedSince(start), testSuitesResults };
}
