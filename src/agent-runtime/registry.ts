import {
  type AgentMessage,
  type RunSummary,
  type TestError,
  type TestResult,
  type TestStatus,
  type TestSuiteResult,
} from "frida-test/protocol.js";

export type TestFn = () => void | Promise<void>;
export type HookFn = () => void | Promise<void>;

type NodeKind = "describe" | "it";
type NodeMode = "skip" | "only";

const DEFAULT_TEST_TIMEOUT_MS = 5000;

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
  currentFrame().children.push({ kind, name, fn, mode, timeoutMs });
}

const describeImpl = ((name: string, fn: TestFn): void => registerNode("describe", name, fn)) as DescribeFn;
describeImpl.skip = (name: string, fn: TestFn): void => registerNode("describe", name, fn, "skip");
describeImpl.only = (name: string, fn: TestFn): void => registerNode("describe", name, fn, "only");
export const describe: DescribeFn = describeImpl;

const itImpl = ((name: string, fn: TestFn, timeoutMs?: number): void => registerNode("it", name, fn, undefined, timeoutMs)) as ItFn;
itImpl.skip = (name: string, fn: TestFn, timeoutMs?: number): void => registerNode("it", name, fn, "skip", timeoutMs);
itImpl.only = (name: string, fn: TestFn, timeoutMs?: number): void => registerNode("it", name, fn, "only", timeoutMs);
export const it: ItFn = itImpl;
export const test: ItFn = itImpl; // alias

export const beforeEach = (fn: HookFn): void => {
  currentFrame().hooks.beforeEach.push(fn);
};

export const afterEach = (fn: HookFn): void => {
  currentFrame().hooks.afterEach.push(fn);
};

export const beforeAll = (fn: HookFn): void => {
  currentFrame().hooks.beforeAll.push(fn);
};

export const afterAll = (fn: HookFn): void => {
  currentFrame().hooks.afterAll.push(fn);
};

function serializeError(err: unknown): TestError {
  if (err instanceof Error) {
    return { message: err.message, stack: err.stack };
  }
  return { message: String(err) };
}

function withTimeout<T>(fn: () => T | Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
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

// Setup hooks (beforeEach/beforeAll): stop at the first failure since later hooks may depend on earlier ones.
async function runSetupHooks(hooks: HookFn[]): Promise<TestError | undefined> {
  for (const hook of hooks) {
    try {
      await withTimeout(hook, DEFAULT_TEST_TIMEOUT_MS, "Hook");
    } catch (err) {
      return serializeError(err);
    }
  }
  return undefined;
}

// Teardown hooks (afterEach/afterAll): run every hook regardless of earlier failures, to give cleanup a chance to run.
async function runTeardownHooks(hooks: HookFn[]): Promise<TestError | undefined> {
  let firstError: TestError | undefined;
  for (const hook of hooks) {
    try {
      await withTimeout(hook, DEFAULT_TEST_TIMEOUT_MS, "Hook");
    } catch (err) {
      firstError ??= serializeError(err);
    }
  }
  return firstError;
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

// Recursively expands every describe body in the forest up front (mirroring how Jest collects a
// whole file's structure before running anything), so `.only` can see the entire tree - including
// branches that would otherwise only be discovered lazily, after earlier siblings have already run.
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

function computeSubtreeHasOnly(node: TestSuiteNode): boolean {
  // `.map` (not `.some`) so every child is visited and gets its own `subtreeHasOnly` computed,
  // even after an earlier sibling already turned up a `.only` of its own.
  const childHasOnly = (node.children ?? []).map((child) => computeSubtreeHasOnly(child)).some(Boolean);
  const result = node.mode === "only" || childHasOnly;
  node.subtreeHasOnly = result;
  return result;
}

interface RunCtx {
  anyOnly: boolean;
  ancestorSkipped: boolean;
  ancestorOnly: boolean;
}

function isNodeSkipped(node: TestSuiteNode, ctx: RunCtx): boolean {
  if (ctx.ancestorSkipped || node.mode === "skip") return true;
  if (!ctx.anyOnly) return false;

  const onlyHere = ctx.ancestorOnly || node.mode === "only";
  if (node.kind === "it") return !onlyHere;
  // A describe with no `.only` on itself or an ancestor is still run if some descendant has `.only`;
  // we need to recurse into it to reach that descendant, even though its own tests are skipped.
  return !onlyHere && !(node.subtreeHasOnly ?? false);
}

function childRunCtx(node: TestSuiteNode, ctx: RunCtx): RunCtx {
  return {
    anyOnly: ctx.anyOnly,
    ancestorSkipped: ctx.ancestorSkipped || node.mode === "skip",
    ancestorOnly: ctx.ancestorOnly || node.mode === "only",
  };
}

function buildSkippedResult(node: TestSuiteNode): { result: TestResult; counts: Counts } {
  if (node.kind === "it") {
    return { result: { name: node.name, status: "skipped", durationMs: 0 }, counts: { total: 1, passed: 0, failed: 0, skipped: 1 } };
  }

  const children: TestResult[] = [];
  let counts = ZERO_COUNTS;
  for (const child of node.children ?? []) {
    const childRun = buildSkippedResult(child);
    children.push(childRun.result);
    counts = addCounts(counts, childRun.counts);
  }
  return { result: { name: node.name, status: "skipped", durationMs: 0, children }, counts };
}

async function runTestSuiteNode(node: TestSuiteNode, parentHooks: EachHooks, ctx: RunCtx): Promise<{ result: TestResult; counts: Counts }> {
  const start = Date.now();

  if (node.kind === "describe") {
    const nodes = node.children ?? [];
    const hooks = node.hooks ?? createHooksBag();
    const error = node.expandError;

    if (error) {
      const children: TestResult[] = nodes.map((child) => ({
        name: child.name,
        status: "failed",
        durationMs: 0,
        error: { message: `parent suite "${node.name}" failed before this test could run` },
      }));
      // Count each reported child once; fall back to counting the suite itself
      // only when it has none, so an empty-but-broken suite isn't invisible.
      const failedCount = Math.max(1, children.length);
      const counts: Counts = { total: failedCount, passed: 0, failed: failedCount, skipped: 0 };
      const result: TestResult = {
        name: node.name,
        status: "failed",
        durationMs: Date.now() - start,
        error,
        children,
      };
      return { result, counts };
    }

    if (isNodeSkipped(node, ctx)) {
      return buildSkippedResult(node);
    }

    const combinedHooks: EachHooks = {
      beforeEach: [...parentHooks.beforeEach, ...hooks.beforeEach],
      afterEach: [...hooks.afterEach, ...parentHooks.afterEach],
    };

    const beforeAllError = await runSetupHooks(hooks.beforeAll);
    if (beforeAllError) {
      const children: TestResult[] = nodes.map((child) => ({
        name: child.name,
        status: "failed",
        durationMs: 0,
        error: { message: `parent suite "${node.name}" failed before this test could run` },
      }));
      await runTeardownHooks(hooks.afterAll);
      const failedCount = Math.max(1, children.length);
      const counts: Counts = { total: failedCount, passed: 0, failed: failedCount, skipped: 0 };
      const result: TestResult = {
        name: node.name,
        status: "failed",
        durationMs: Date.now() - start,
        error: beforeAllError,
        children,
      };
      return { result, counts };
    }

    const children: TestResult[] = [];
    let counts = ZERO_COUNTS;
    for (const child of nodes) {
      const childRun = await runTestSuiteNode(child, combinedHooks, childRunCtx(node, ctx));
      children.push(childRun.result);
      counts = addCounts(counts, childRun.counts);
    }

    const afterAllError = await runTeardownHooks(hooks.afterAll);
    if (afterAllError) {
      children.push({ name: "afterAll hook", status: "failed", durationMs: 0, error: afterAllError });
      counts = addCounts(counts, { total: 1, passed: 0, failed: 1, skipped: 0 });
    }

    const status: TestStatus = counts.failed > 0 ? "failed" : "passed";
    const result: TestResult = { name: node.name, status, durationMs: Date.now() - start, children };
    return { result, counts };
  }

  // Leaf test.
  if (isNodeSkipped(node, ctx)) {
    return buildSkippedResult(node);
  }

  const beforeEachError = await runSetupHooks(parentHooks.beforeEach);
  let result: TestResult;
  let counts: Counts;
  if (beforeEachError) {
    result = { name: node.name, status: "failed", durationMs: 0, error: beforeEachError };
    counts = { total: 1, passed: 0, failed: 1, skipped: 0 };
  } else {
    try {
      await withTimeout(node.fn, node.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS, `Test "${node.name}"`);
      result = { name: node.name, status: "passed", durationMs: 0 };
      counts = { total: 1, passed: 1, failed: 0, skipped: 0 };
    } catch (err) {
      result = { name: node.name, status: "failed", durationMs: 0, error: serializeError(err) };
      counts = { total: 1, passed: 0, failed: 1, skipped: 0 };
    }
  }

  const afterEachError = await runTeardownHooks(parentHooks.afterEach);
  if (afterEachError && result.status === "passed") {
    result = { ...result, status: "failed", error: afterEachError };
    counts = { total: 1, passed: 0, failed: 1, skipped: 0 };
  }

  return { result: { ...result, durationMs: Date.now() - start }, counts };
}

export async function runTests(nodes: TestSuiteNode[], emit: (message: AgentMessage) => void, verbose: boolean = false): Promise<RunSummary> {
  const start = Date.now();
  void verbose; // reserved for host-side lifecycle/progress logging; error details always include stacks now.

  await collectAll(nodes);
  // `.map` (not `.some`) so every node's `subtreeHasOnly` gets computed - `.some` would short-circuit
  // once it found one `.only` and skip populating the flag for later siblings' own subtrees.
  const anyOnly = nodes.map((node) => computeSubtreeHasOnly(node)).some(Boolean);
  const rootCtx: RunCtx = { anyOnly, ancestorSkipped: false, ancestorOnly: false };

  const beforeAllError = await runSetupHooks(rootHooks.beforeAll);
  if (beforeAllError) {
    const testSuitesResults: TestSuiteResult[] = nodes.map((node) => {
      emit({ type: "test-suite-started", name: node.name });
      const testResult: TestResult = { name: node.name, status: "failed", durationMs: 0, error: beforeAllError };
      const suiteResult: TestSuiteResult = { name: node.name, testResult, status: "failed" };
      emit({ type: "test-suite-finished", name: node.name, result: suiteResult });
      return suiteResult;
    });
    await runTeardownHooks(rootHooks.afterAll);
    return { total: nodes.length, passed: 0, failed: nodes.length, skipped: 0, durationMs: Date.now() - start, testSuitesResults };
  }

  const parentHooks: EachHooks = { beforeEach: rootHooks.beforeEach, afterEach: rootHooks.afterEach };

  const testSuitesResults: TestSuiteResult[] = [];
  let counts = ZERO_COUNTS;

  for (const node of nodes) {
    emit({ type: "test-suite-started", name: node.name });
    try {
      const { result: testResult, counts: nodeCounts } = await runTestSuiteNode(node, parentHooks, rootCtx);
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
    }
  }

  const afterAllError = await runTeardownHooks(rootHooks.afterAll);
  if (afterAllError) {
    testSuitesResults.push({
      name: "afterAll hook",
      status: "failed",
      testResult: { name: "afterAll hook", status: "failed", durationMs: 0, error: afterAllError },
    });
    counts = addCounts(counts, { total: 1, passed: 0, failed: 1, skipped: 0 });
  }

  return { ...counts, durationMs: Date.now() - start, testSuitesResults };
}
