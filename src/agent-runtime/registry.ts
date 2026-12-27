import type {
  AgentMessage,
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
import { callSite } from "./callSite.js";
import { addFailure, serializeError, TimeoutError, toFailure, type Failure } from "./failure.js";
import { describeThrown, formatValue, safely } from "./format.js";
import { trackAssertionsOfStep } from "./openAssertions.js";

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

// Kept from before the test files load, as a test can replace them.
const now = Date.now;
const startTimer = setTimeout;
const stopTimer = clearTimeout;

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
  location?: SourceLocation;
  // The file whose hooks apply. Only set at the top level.
  file?: TestFile;
  children?: TestSuiteNode[];
  hooks?: HooksBag;
  expandError?: TestError;
  subtreeHasOnly?: boolean;
  matchesFilter?: boolean;
  decision?: Decision;
}

// What happens to a node in this run, decided before the first hook runs.
interface Decision {
  skipped: boolean;
  tests: number;
  skippedTests: number;
  // Without the tests below a describe() that failed while it registered them.
  testsToRun: number;
  // The describe() failed before the run: it threw, or it has no test.
  error?: TestError;
  failsBelow: boolean;
}

interface Hook {
  fn: HookFn;
  location?: SourceLocation;
}

type HookKind = "beforeEach" | "afterEach" | "beforeAll" | "afterAll";
type HooksBag = Record<HookKind, Hook[]>;
type EachHooks = Pick<HooksBag, "beforeEach" | "afterEach">;

function createHooksBag(): HooksBag {
  return { beforeEach: [], afterEach: [], beforeAll: [], afterAll: [] };
}

const NO_HOOKS: Readonly<HooksBag> = createHooksBag();

interface Frame {
  children: TestSuiteNode[];
  hooks: HooksBag;
}

interface TestFile {
  id: string;
  name: string;
  hooks: HooksBag;
  registeredTests: boolean;
}

export const registry: TestSuiteNode[] = [];
const rootHooks: HooksBag = createHooksBag();
const stack: Frame[] = [{ children: registry, hooks: rootHooks }];

const testFiles: TestFile[] = [];

// The bundler calls this before each test file loads: the id is the path that source maps give the file, the name is for people.
export function beginFile(id: string, name: string): void {
  testFiles.push({ id, name, hooks: createHooksBag(), registeredTests: false });
}

const fileWithId = (id: string | undefined): TestFile | undefined => testFiles.find((file) => file.id === id);

// The last file is the one that is loading.
const fileOf = (location: SourceLocation | undefined): TestFile | undefined => fileWithId(location?.file) ?? testFiles.at(-1);

let testsCollected = false;
let lateRegistrations: TestResult[] = [];

function currentFrame(): Frame {
  return stack[stack.length - 1];
}

const isAtTopLevel = (): boolean => stack.length === 1;

// Not thrown, as nobody would see an error in a promise or in a callback of the target.
function rememberLateRegistration(name: string, call: string, whatDidNotRun: string): void {
  const { stack, location } = callSite();
  const during = runningStep === undefined ? "" : ` Running at that time: ${runningStep}.`;
  const message =
    `${call} was called after the run had started, so ${whatDidNotRun}. ` +
    `Call it while the test file loads, not in a test, a hook or a callback such as Java.perform().${during}`;
  lateRegistrations.push({
    name,
    status: "failed",
    durationMs: 0,
    error: { message, stack },
    ...(location !== undefined && { location }),
  });
}

function registerNode(kind: NodeKind, name: string, fn: TestFn, mode?: NodeMode, timeoutMs?: number): void {
  const node: TestSuiteNode = { kind, name: nameText(name), fn, mode, timeoutMs };
  const call = `${kind}(${JSON.stringify(node.name)})`;
  if (testsCollected) {
    rememberLateRegistration(node.name, call, kind === "it" ? "it didn't run" : "its tests didn't run");
    return;
  }

  node.location = callSite().location;
  if (isAtTopLevel()) node.file = fileOf(node.location);
  const file = node.file ?? fileWithId(node.location?.file);
  if (file !== undefined) file.registeredTests = true;

  if (typeof fn !== "function") {
    node.fn = failWith(`${call} needs a function as its second argument, but got ${formatValue(fn)}`);
  } else if (safely(() => Number.isNaN(effectiveTimeoutMs(timeoutMs))) !== false) {
    node.fn = failWith(`${call} needs a number of milliseconds as its timeout, but got ${formatValue(timeoutMs)}`);
    node.timeoutMs = undefined;
  }
  currentFrame().children.push(node);
}

function registerHook(kind: HookKind, fn: HookFn): void {
  if (testsCollected) {
    rememberLateRegistration(`${kind} hook`, `${kind}()`, "it didn't run");
    return;
  }
  const { location } = callSite();
  const hook: Hook = { fn: typeof fn === "function" ? fn : failWith(`${kind}() needs a function, but got ${formatValue(fn)}`), location };
  // A module that several test files share, e.g. a setup file, registers its hooks outside of any test file: they apply to all.
  const isOfOneFile = isAtTopLevel() && location !== undefined;
  const { hooks } = (isOfOneFile ? fileOf(location) : undefined) ?? currentFrame();
  hooks[kind].push(hook);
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

let emitMessage: (message: AgentMessage) => void = () => {};
let currentSuite: string | undefined;
let runningStep: string | undefined;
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

const nextTurn = (): Promise<void> => new Promise((resolve) => void startTimer(resolve, 0));

// The stack of an error in a test then ends in the test. V8 would follow an await, or resolve() given to then(), to the caller.
const callApart = (fn: HookFn): Promise<void> =>
  new Promise((resolve, reject) => {
    void Promise.resolve()
      .then(fn)
      .then(
        () => resolve(),
        (error: unknown) => reject(error),
      );
  });

function withTimeout(fn: HookFn, timeoutMs: number, label: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const assertions = trackAssertionsOfStep();
    const timer = startTimer(() => {
      const reason = assertions.isWaiting() ? ", while it waited for an assertion with .resolves or .rejects that wasn't awaited" : "";
      reject(new TimeoutError(`${label} timed out after ${timeoutMs}ms${reason}`));
    }, timeoutMs);
    const run = async (): Promise<void> => {
      await callApart(fn);
      await assertions.settle();
      // The timer of a step that blocked the thread past its timeout fires only now.
      await nextTurn();
    };
    const finish = (settle: () => void): void => {
      stopTimer(timer);
      settle();
    };
    run().then(
      () => finish(resolve),
      (err: unknown) => finish(() => reject(err)),
    );
  });
}

function describeStep(step: StepKind, path: string[]): string {
  const target = path.length === 0 ? "" : JSON.stringify(path.join(" > "));
  if (step === "test") return `the test ${target}`;
  return `${step === "afterEach" || step === "afterAll" ? "an" : "a"} ${step} hook${target && ` of ${target}`}`;
}

async function runStep(
  step: StepKind,
  path: string[],
  fn: HookFn,
  timeoutMs: number,
  label: string,
  location?: SourceLocation,
): Promise<Failure | undefined> {
  await announceStep(step, path, timeoutMs, location);
  runningStep = describeStep(step, path);
  try {
    await withTimeout(fn, timeoutMs, label);
    return undefined;
  } catch (err) {
    // Frida reports the errors of callbacks to the host, which adds them to the step that it knows as the current one.
    await nextTurn();
    return toFailure(err);
  } finally {
    runningStep = undefined;
  }
}

const runHook = (hook: Hook, kind: HookKind, path: string[], location?: SourceLocation): Promise<Failure | undefined> =>
  runStep(kind, path, hook.fn, effectiveTimeoutMs(), `${kind} hook`, location ?? hook.location);

async function runSetupHooks(
  hooks: Hook[],
  kind: "beforeEach" | "beforeAll",
  path: string[],
  location?: SourceLocation,
): Promise<Failure | undefined> {
  for (const hook of hooks) {
    const failure = await runHook(hook, kind, path, location);
    if (failure) return failure;
  }
  return undefined;
}

async function runTeardownHooks(
  hooks: Hook[],
  kind: "afterEach" | "afterAll",
  path: string[],
  location?: SourceLocation,
): Promise<Failure | undefined> {
  let failure: Failure | undefined;
  for (const hook of hooks) {
    failure = addFailure(failure, await runHook(hook, kind, path, location), `Another ${kind} hook`);
  }
  return failure;
}

// The afterAll hooks also run after a failed beforeAll, as it can have set up a part.
async function runBeforeAllHooks(hooks: HooksBag, path: string[], location?: SourceLocation): Promise<Failure | undefined> {
  const failure = await runSetupHooks(hooks.beforeAll, "beforeAll", path, location);
  if (failure === undefined) return undefined;
  return addFailure(failure, await runTeardownHooks(hooks.afterAll, "afterAll", path, location), "An afterAll hook");
}

interface Counts {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
}

const NO_TESTS: Counts = { total: 0, passed: 0, failed: 0, skipped: 0 };

function addCounts(a: Counts, b: Counts): Counts {
  return { total: a.total + b.total, passed: a.passed + b.passed, failed: a.failed + b.failed, skipped: a.skipped + b.skipped };
}

const countOne = (status: TestStatus): Counts => ({ ...NO_TESTS, total: 1, [status]: 1 });

function countResult(result: TestResult): Counts {
  if (result.children === undefined) return countOne(result.status);
  const counts = result.children.map(countResult).reduce(addCounts, NO_TESTS);
  return result.error !== undefined && counts.failed === 0 ? addCounts(counts, countOne("failed")) : counts;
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

const sum = (numbers: number[]): number => numbers.reduce((a, b) => a + b, 0);

function noTestError(node: TestSuiteNode): TestError {
  return {
    message:
      `describe(${JSON.stringify(node.name)}) has no test. Call it() directly in its function, not in a callback such as Java.perform(), ` +
      `and use describe.skip() or it.skip() for tests that this target can't run.`,
  };
}

function decide(node: TestSuiteNode, ctx: RunCtx): Decision {
  const skipped = isNodeSkipped(node, ctx);
  if (node.kind === "it") {
    node.decision = { skipped, tests: 1, skippedTests: skipped ? 1 : 0, testsToRun: skipped ? 0 : 1, failsBelow: false };
    return node.decision;
  }

  const below = (node.children ?? []).map((child) => decide(child, childRunCtx(node, ctx)));
  const tests = sum(below.map((child) => child.tests));
  const failsBelow = below.some((child) => child.error !== undefined || child.failsBelow);
  // The filter or an .only elsewhere can't tell which tests a describe() that threw would have had, so it fails.
  let error = ctx.ancestorSkipped ? undefined : node.expandError;
  if (error === undefined && !skipped && tests === 0 && !failsBelow) error = noTestError(node);
  node.decision = {
    skipped,
    tests,
    skippedTests: sum(below.map((child) => child.skippedTests)),
    testsToRun: node.expandError === undefined ? sum(below.map((child) => child.testsToRun)) : 0,
    error,
    failsBelow,
  };
  return node.decision;
}

const decisionOf = (node: TestSuiteNode): Decision => node.decision!;

const skippedTest = (node: TestSuiteNode): TestResult => located({ name: node.name, status: "skipped", durationMs: 0 }, node);

function describeResult(node: TestSuiteNode, children: TestResult[], durationMs: number, failure?: Failure): TestResult {
  const failed = failure !== undefined || children.some((child) => child.status === "failed");
  const skipped = children.length === 0 ? decisionOf(node).skipped : children.every((child) => child.status === "skipped");
  return located({ name: node.name, status: failed ? "failed" : skipped ? "skipped" : "passed", durationMs, ...failure, children }, node);
}

// The result of a node that can't run because of the failure.
function failedResult(node: TestSuiteNode, failure: Failure, durationMs: number): TestResult {
  if (node.kind === "it") return located({ name: node.name, status: "failed", durationMs, ...failure }, node);
  return describeResult(node, resultsBelowFailed(node, node.name), durationMs, failure);
}

function resultsBelowFailed(node: TestSuiteNode, failedSuite: string): TestResult[] {
  return (node.children ?? []).map((child) => {
    const { skipped, error } = decisionOf(child);
    if (error !== undefined) return failedResult(child, { error }, 0);
    if (child.kind === "describe") return describeResult(child, resultsBelowFailed(child, failedSuite), 0);
    if (skipped) return skippedTest(child);
    return failedResult(child, { error: { message: `parent suite "${failedSuite}" failed before this test could run` } }, 0);
  });
}

const addEachHooks = (outer: EachHooks, inner: EachHooks): EachHooks => ({
  beforeEach: [...outer.beforeEach, ...inner.beforeEach],
  afterEach: [...inner.afterEach, ...outer.afterEach],
});

function runNode(node: TestSuiteNode, eachHooks: EachHooks, parentPath: string[]): Promise<TestResult> {
  const path = [...parentPath, node.name];
  return node.kind === "describe" ? runDescribe(node, eachHooks, path) : runTest(node, eachHooks, path);
}

async function runDescribe(node: TestSuiteNode, eachHooks: EachHooks, path: string[]): Promise<TestResult> {
  const { error, testsToRun } = decisionOf(node);
  if (error !== undefined) return failedResult(node, { error }, 0);

  const start = now();
  const hooks = (testsToRun > 0 ? node.hooks : undefined) ?? NO_HOOKS;
  const beforeAllFailure = await runBeforeAllHooks(hooks, path, node.location);
  if (beforeAllFailure) return failedResult(node, beforeAllFailure, elapsedSince(start));

  const children: TestResult[] = [];
  for (const child of node.children ?? []) {
    children.push(await runNode(child, addEachHooks(eachHooks, hooks), path));
  }

  const afterAllFailure = await runTeardownHooks(hooks.afterAll, "afterAll", path, node.location);
  if (afterAllFailure) children.push({ name: "afterAll hook", status: "failed", durationMs: 0, ...afterAllFailure });
  return describeResult(node, children, elapsedSince(start));
}

async function runTest(node: TestSuiteNode, eachHooks: EachHooks, path: string[]): Promise<TestResult> {
  if (decisionOf(node).skipped) return skippedTest(node);

  const start = now();
  const failure =
    (await runSetupHooks(eachHooks.beforeEach, "beforeEach", path, node.location)) ??
    (await runStep("test", path, node.fn, effectiveTimeoutMs(node.timeoutMs), `Test "${node.name}"`, node.location));
  const afterEachFailure = await runTeardownHooks(eachHooks.afterEach, "afterEach", path, node.location);
  const failures = addFailure(failure, afterEachFailure, "An afterEach hook");

  const result = located({ name: node.name, status: failures ? "failed" : "passed", durationMs: elapsedSince(start), ...failures }, node);
  if (currentSuite !== undefined) emitMessage({ type: "test-finished", suite: currentSuite, path, result });
  return result;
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
  lateRegistrations = [];
  try {
    return await runAll(nodes, options.testNamePattern);
  } finally {
    emitMessage = () => {};
    currentSuite = undefined;
    acknowledgeSteps = false;
    timeoutFactor = 1;
    testsCollected = false;
  }
}

function decideAll(nodes: TestSuiteNode[], testNamePattern: string | undefined): void {
  const anyOnly = markSubtreeHasOnly(nodes);
  // Recompute on every run since --watch reuses the registry across runs.
  if (testNamePattern === undefined) {
    nodes.forEach(clearMatchesFilter);
  } else {
    markMatchingFilter(nodes, new RegExp(testNamePattern, "i"), []);
  }
  for (const node of nodes) decide(node, { anyOnly, ancestorSkipped: false, ancestorOnly: false });
}

async function runSuite(name: string, run: () => TestResult | Promise<TestResult>): Promise<TestSuiteResult> {
  emitMessage({ type: "test-suite-started", name });
  currentSuite = name;
  let testResult: TestResult;
  try {
    testResult = await run();
  } catch (err) {
    testResult = { name, status: "failed", durationMs: 0, error: serializeError(err) };
  } finally {
    currentSuite = undefined;
  }
  const result: TestSuiteResult = { name, testResult, status: testResult.status };
  emitMessage({ type: "test-suite-finished", name, result });
  return result;
}

const failedSuite = (name: string, failure: Failure): Promise<TestSuiteResult> =>
  runSuite(name, () => ({ name, status: "failed", durationMs: 0, ...failure }));

// The tests of a file don't have to follow each other: a file can import another one after its first test.
async function runFileNodes(nodes: TestSuiteNode[], runFailure: Failure | undefined): Promise<TestSuiteResult[]> {
  const suites: TestSuiteResult[] = [];
  const fileFailures = new Map<TestFile, Failure | undefined>();
  const runs = (node: TestSuiteNode): boolean => decisionOf(node).testsToRun > 0;

  for (const [index, node] of nodes.entries()) {
    const { file } = node;
    const fileHooks = runs(node) && runFailure === undefined ? file?.hooks : undefined;
    if (file && fileHooks && !fileFailures.has(file)) fileFailures.set(file, await runBeforeAllHooks(fileHooks, []));

    const failure = runs(node) ? (runFailure ?? (file && fileFailures.get(file))) : undefined;
    const start = now();
    const eachHooks = addEachHooks(rootHooks, fileHooks ?? NO_HOOKS);
    suites.push(await runSuite(node.name, () => (failure ? failedResult(node, failure, elapsedSince(start)) : runNode(node, eachHooks, []))));

    const isLastOfFile = nodes.findLastIndex((other) => other.file === file && runs(other)) === index;
    if (file && fileHooks && isLastOfFile && failure === undefined) {
      const afterAllFailure = await runTeardownHooks(fileHooks.afterAll, "afterAll", []);
      if (afterAllFailure) suites.push(await failedSuite(`afterAll hook of ${file.name}`, afterAllFailure));
    }
  }
  return suites;
}

const NO_TEST_IN_FILE =
  "No test was registered while the file loaded. Call describe() and it() at the top level, not in a callback such as Java.perform(), " +
  "and use describe.skip() for tests that this target can't run.";

async function runAll(registered: TestSuiteNode[], testNamePattern: string | undefined): Promise<RunSummary> {
  const start = now();

  await collectAll(registered);
  testsCollected = true;
  const nodes = [...registered];
  decideAll(nodes, testNamePattern);

  const plan = nodes.map((node): PlannedSuite => {
    const { tests, skippedTests } = decisionOf(node);
    return { name: node.name, tests, skipped: skippedTests };
  });
  emitMessage({ type: "run-started", suites: plan });

  const hooks = nodes.some((node) => decisionOf(node).testsToRun > 0) ? rootHooks : NO_HOOKS;
  const beforeAllFailure = await runBeforeAllHooks(hooks, []);
  const suites = await runFileNodes(nodes, beforeAllFailure);

  for (const file of testFiles) {
    if (!file.registeredTests) suites.push(await failedSuite(file.name, { error: { message: NO_TEST_IN_FILE } }));
  }

  if (beforeAllFailure === undefined) {
    const afterAllFailure = await runTeardownHooks(hooks.afterAll, "afterAll", []);
    if (afterAllFailure) suites.push(await failedSuite("afterAll hook", afterAllFailure));
  }

  if (lateRegistrations.length > 0) {
    const name = "(registered too late)";
    suites.push(await runSuite(name, () => ({ name, status: "failed", durationMs: 0, children: [...lateRegistrations] })));
  }

  const counts = suites.map(({ testResult }) => countResult(testResult!)).reduce(addCounts, NO_TESTS);
  return { ...counts, durationMs: elapsedSince(start), testSuitesResults: suites };
}
