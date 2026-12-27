export type TestStatus = "passed" | "failed" | "skipped";

export type FailureReason = "timeout" | "crashed" | "incomplete";

export interface TestError {
  message: string;
  stack?: string;
  matcher?: string;
  expected?: string;
  actual?: string;
}

export interface SourceLocation {
  file: string;
  line: number;
  column: number;
}

export interface OutputEntry {
  level: string;
  text: string;
}

export interface TestResult {
  name: string;
  status: TestStatus;
  durationMs: number;
  error?: TestError;
  failureReason?: FailureReason;
  location?: SourceLocation;
  output?: OutputEntry[];
  children?: TestResult[];
}

export interface TestSuiteResult {
  name: string;
  status: TestStatus;
  testResult?: TestResult;
}

export type StepKind = "test" | "beforeEach" | "afterEach" | "beforeAll" | "afterAll";

export interface PlannedSuite {
  name: string;
  tests: number;
  // How many of the tests .skip, an .only elsewhere or the name filter skips.
  skipped?: number;
}

export type AgentMessage =
  | { type: "agent-ready" }
  | { type: "run-started"; suites: PlannedSuite[] }
  | { type: "test-suite-started"; name: string }
  | { type: "step-started"; suite?: string; path: string[]; step: StepKind; timeoutMs: number; location?: SourceLocation }
  | { type: "test-finished"; suite: string; path: string[]; result: TestResult }
  | { type: "test-suite-finished"; name: string; result: TestSuiteResult }
  | { type: "resume-request" }
  | { type: "run-finished" };

// Several messages that the agent sends as one.
export interface AgentMessageBatch {
  type: "batch";
  messages: AgentMessage[];
}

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

export function isAgentMessageType(type: unknown): type is AgentMessage["type"] {
  return typeof type === "string" && Object.hasOwn(AGENT_MESSAGE_TYPES, type);
}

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
  return isRecord(value) && isString(value.name) && isCount(value.tests) && (value.skipped === undefined || isCount(value.skipped));
}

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

// The messages of the batch are not checked.
export function isAgentMessageBatch(value: unknown): value is { type: "batch"; messages: unknown[] } {
  return isRecord(value) && value.type === "batch" && Array.isArray(value.messages);
}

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

export type HostMessage = { type: "resume-ack" } | { type: "step-ack" };

export interface RunOptions {
  // Wait for host step-ack before each step so a crash cannot lose the preceding step-started message.
  acknowledgeSteps?: boolean;
  testNamePattern?: string;
  timeoutFactor?: number;
  // Wait until an Android app can run Java code before the tests are collected.
  waitForApp?: boolean;
}

export interface RunAbort {
  reason: Exclude<FailureReason, "incomplete">;
  message: string;
}

export interface RunSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  durationMs: number;
  testSuitesResults: TestSuiteResult[];
  incomplete?: number;
  aborted?: RunAbort;
}
