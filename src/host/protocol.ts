export type TestStatus = "passed" | "failed" | "skipped";

/**
 * Why a test failed when the reason was not an assertion or a thrown error. Always comes with `status: "failed"`, so a
 * consumer that only looks at `status` still counts it correctly.
 * - `timeout`: the test (or one of its hooks) exceeded its timeout.
 * - `crashed`: the target process died or detached while the test was running.
 * - `incomplete`: the test never ran because the run was aborted (crash or unresponsive agent) before reaching it.
 */
export type FailureReason = "timeout" | "crashed" | "incomplete";

export interface TestError {
  message: string;
  /**
   * The error's stack. The agent sends it with the bundle's source-map paths; the host reports it with the paths of its
   * frames relative to the current directory, like `SourceLocation.file`.
   */
  stack?: string;
  /** The matcher that failed, when it compared two values (`toBe`, `toEqual`, `toMatch`, ...). */
  matcher?: string;
  /** The expected value, formatted one property per line for a line diff. Set together with `actual`. */
  expected?: string;
  /** The received value, formatted like `expected`. */
  actual?: string;
}

/** Where a `describe` or `it`/`test` was declared. */
export interface SourceLocation {
  /**
   * The test file. The agent sends it as the bundle's source map names it (relative, with leading `../`); the host
   * reports it relative to the current directory.
   */
  file: string;
  line: number;
  column: number;
}

/** A line the agent logged with `console.*`. */
export interface OutputEntry {
  /** As Frida reports it: `info` (console.log), `warning` (console.warn) or `error` (console.error). */
  level: string;
  text: string;
}

export interface TestResult {
  name: string;
  status: TestStatus;
  durationMs: number;
  error?: TestError;
  failureReason?: FailureReason;
  /** Where the test or describe was declared; absent when it can't be told (e.g. declared outside a `*.test.*` file). */
  location?: SourceLocation;
  /**
   * What the test logged with `console.*`, its beforeEach/afterEach hooks included. Added by the host, to tests only,
   * and only when they logged something.
   */
  output?: OutputEntry[];
  children?: TestResult[];
}

export interface TestSuiteResult {
  name: string;
  status: TestStatus;
  testResult?: TestResult;
}

/** A unit of work the agent bounds with a timeout. `beforeAll`/`afterAll` belong to a describe, the others to a test. */
export type StepKind = "test" | "beforeEach" | "afterEach" | "beforeAll" | "afterAll";

export interface PlannedSuite {
  name: string;
  /** Number of `it`/`test` leaves in the suite, skipped ones included. */
  tests: number;
}

export type AgentMessage =
  | { type: "agent-ready" }
  | { type: "run-started"; suites: PlannedSuite[] }
  | { type: "test-suite-started"; name: string }
  /**
   * Sent before every step that runs user code under a timeout, so the host can tell an agent whose JavaScript thread is
   * blocked (and can no longer enforce its own timeout) from a slow one. `suite` is absent for root-level hooks. `path`
   * holds the names from the suite's top-level node down to the test (or, for `beforeAll`/`afterAll`, the describe).
   */
  | { type: "step-started"; suite?: string; path: string[]; step: StepKind; timeoutMs: number; location?: SourceLocation }
  | { type: "test-finished"; suite: string; path: string[]; result: TestResult }
  | { type: "test-suite-finished"; name: string; result: TestSuiteResult }
  /** Sent by `fridaTest.resume()`; the host resumes a target spawned with `--pause` and answers with `resume-ack`. */
  | { type: "resume-request" }
  | { type: "run-finished" };

const AGENT_MESSAGE_TYPES: Record<AgentMessage["type"], true> = {
  "agent-ready": true,
  "run-started": true,
  "test-suite-started": true,
  "step-started": true,
  "test-finished": true,
  "test-suite-finished": true,
  "resume-request": true,
  "run-finished": true,
};

/** Whether `type` names a message of the agent; `isAgentMessage` also checks the message's fields. */
export function isAgentMessageType(type: unknown): type is AgentMessage["type"] {
  return typeof type === "string" && Object.hasOwn(AGENT_MESSAGE_TYPES, type);
}

/** How deep a result tree may nest (describes in describes); deeper trees are rejected rather than walked. */
export const MAX_RESULT_DEPTH = 256;

const TEST_STATUSES: readonly unknown[] = ["passed", "failed", "skipped"] satisfies TestStatus[];
const FAILURE_REASONS: readonly unknown[] = ["timeout", "crashed", "incomplete"] satisfies FailureReason[];
const STEP_KINDS: readonly unknown[] = ["test", "beforeEach", "afterEach", "beforeAll", "afterAll"] satisfies StepKind[];

type Fields = Record<string, unknown>;

const isRecord = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string";
const isOptionalString = (value: unknown): boolean => value === undefined || isString(value);
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isDuration = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString);

function isSourceLocation(value: unknown): value is SourceLocation {
  return isRecord(value) && isString(value.file) && isCount(value.line) && isCount(value.column);
}

function isTestError(value: unknown): value is TestError {
  return (
    isRecord(value) &&
    isString(value.message) &&
    isOptionalString(value.stack) &&
    isOptionalString(value.matcher) &&
    isOptionalString(value.expected) &&
    isOptionalString(value.actual)
  );
}

function isOutputEntry(value: unknown): value is OutputEntry {
  return isRecord(value) && isString(value.level) && isString(value.text);
}

export function isTestResult(value: unknown, depth: number = 0): value is TestResult {
  if (depth > MAX_RESULT_DEPTH || !isRecord(value)) return false;
  return (
    isString(value.name) &&
    TEST_STATUSES.includes(value.status) &&
    isDuration(value.durationMs) &&
    (value.error === undefined || isTestError(value.error)) &&
    (value.failureReason === undefined || FAILURE_REASONS.includes(value.failureReason)) &&
    (value.location === undefined || isSourceLocation(value.location)) &&
    (value.output === undefined || (Array.isArray(value.output) && value.output.every(isOutputEntry))) &&
    (value.children === undefined || (Array.isArray(value.children) && value.children.every((child) => isTestResult(child, depth + 1))))
  );
}

export function isTestSuiteResult(value: unknown): value is TestSuiteResult {
  return (
    isRecord(value) &&
    isString(value.name) &&
    TEST_STATUSES.includes(value.status) &&
    (value.testResult === undefined || isTestResult(value.testResult))
  );
}

function isPlannedSuite(value: unknown): value is PlannedSuite {
  return isRecord(value) && isString(value.name) && isCount(value.tests);
}

/**
 * Whether `value` is a message of the agent, with every field of the right type. The agent runs test files, which are
 * not trusted: the host acts only on messages that have the shape it expects, and ignores the rest.
 */
export function isAgentMessage(value: unknown): value is AgentMessage {
  if (!isRecord(value)) return false;
  const { type } = value;
  if (!isAgentMessageType(type)) return false;
  switch (type) {
    case "agent-ready":
    case "resume-request":
    case "run-finished":
      return true;
    case "run-started":
      return Array.isArray(value.suites) && value.suites.every(isPlannedSuite);
    case "test-suite-started":
      return isString(value.name);
    case "step-started":
      return (
        isOptionalString(value.suite) &&
        isStringArray(value.path) &&
        STEP_KINDS.includes(value.step) &&
        isDuration(value.timeoutMs) &&
        (value.location === undefined || isSourceLocation(value.location))
      );
    case "test-finished":
      return isString(value.suite) && isStringArray(value.path) && isTestResult(value.result);
    case "test-suite-finished":
      return isString(value.name) && isTestSuiteResult(value.result);
  }
}

/** Whether `value`, what the agent's `runTests` RPC export returned, is a well-formed `RunSummary`. */
export function isRunSummary(value: unknown): value is RunSummary {
  return (
    isRecord(value) &&
    isCount(value.total) &&
    isCount(value.passed) &&
    isCount(value.failed) &&
    isCount(value.skipped) &&
    isDuration(value.durationMs) &&
    Array.isArray(value.testSuitesResults) &&
    value.testSuitesResults.every(isTestSuiteResult) &&
    (value.incomplete === undefined || isCount(value.incomplete)) &&
    (value.aborted === undefined ||
      (isRecord(value.aborted) && (value.aborted.reason === "timeout" || value.aborted.reason === "crashed") && isString(value.aborted.message)))
  );
}

/** Messages the host posts to the agent. */
export type HostMessage = { type: "resume-ack" } | { type: "step-ack" };

/** Options of the agent's `runTests(verbose, options)` RPC export. */
export interface RunOptions {
  /**
   * Wait for a `step-ack` from the host after each `step-started` before running the step. Messages still queued in the
   * target when it dies are lost, so without this the host may blame a crash on an earlier step than the one running.
   */
  acknowledgeSteps?: boolean;
  /**
   * Run only the tests whose full name (the names from the suite's top-level node down to the test, joined by spaces)
   * matches this regular expression, case-insensitively; the others are reported as skipped.
   */
  testNamePattern?: string;
}

export interface RunAbort {
  reason: Exclude<FailureReason, "incomplete">;
  message: string;
}

export interface RunSummary {
  total: number;
  passed: number;
  /** Includes the tests counted in `incomplete`. */
  failed: number;
  skipped: number;
  durationMs: number;
  testSuitesResults: TestSuiteResult[];
  /** Tests that never ran because the run was aborted; present only when the run was aborted. */
  incomplete?: number;
  /** Set when the run was cut short by a crash or an unresponsive agent. */
  aborted?: RunAbort;
}
