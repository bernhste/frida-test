import { describe, expect, it } from "@jest/globals";
import { isAgentMessage, isRunSummary, MAX_RESULT_DEPTH, type TestResult } from "../../src/host/protocol.js";

const result: TestResult = {
  name: "s",
  status: "failed",
  durationMs: 3,
  location: { file: "../a.test.ts", line: 1, column: 2 },
  children: [
    {
      name: "t",
      status: "failed",
      durationMs: 1,
      failureReason: "timeout",
      error: { message: "m", stack: "S", matcher: "toBe", expected: "1", actual: "2" },
    },
  ],
};

describe("isAgentMessage", () => {
  it.each([
    { type: "agent-ready" },
    { type: "run-started", suites: [{ name: "s", tests: 2 }] },
    { type: "test-suite-started", name: "s" },
    { type: "step-started", path: [], step: "beforeAll", timeoutMs: 5 },
    { type: "step-started", suite: "s", path: ["s", "t"], step: "test", timeoutMs: 0, location: { file: "f", line: 1, column: 1 } },
    { type: "test-finished", suite: "s", path: ["s", "t"], result },
    { type: "test-suite-finished", name: "s", result: { name: "s", status: "skipped" } },
    { type: "test-suite-finished", name: "s", result: { name: "s", status: "failed", testResult: result } },
    { type: "resume-request" },
    { type: "run-finished" },
  ])("accepts %j", (message) => {
    expect(isAgentMessage(message)).toBe(true);
  });

  it.each([null, undefined, 42, "agent-ready", [], {}, { type: 1 }, { type: "nope" }, { type: "toString" }, { type: "constructor" }])(
    "rejects %p",
    (value) => {
      expect(isAgentMessage(value)).toBe(false);
    },
  );

  it.each([
    { type: "run-started" },
    { type: "run-started", suites: [{ name: "s", tests: -1 }] },
    { type: "test-suite-started", name: 1 },
    { type: "step-started", path: "s", step: "test", timeoutMs: 5 },
    { type: "step-started", path: [], step: "teardown", timeoutMs: 5 },
    { type: "step-started", path: [], step: "test", timeoutMs: Infinity },
    { type: "step-started", path: [], step: "test", timeoutMs: 5, location: { file: "f" } },
    { type: "test-finished", suite: "s", path: ["t"], result: { name: "t", status: "great", durationMs: 1 } },
    { type: "test-finished", suite: "s", path: ["t"], result: { name: "t", status: "passed", durationMs: 1, children: {} } },
    { type: "test-finished", suite: "s", path: ["t"], result: { name: "t", status: "failed", durationMs: 1, error: { message: {} } } },
    { type: "test-finished", suite: "s", path: ["t"], result: { name: "t", status: "failed", durationMs: 1, failureReason: "bored" } },
    { type: "test-suite-finished", name: "s", result: { name: "s", status: "passed", testResult: { name: "t" } } },
  ])("rejects the malformed %j", (message) => {
    expect(isAgentMessage(message)).toBe(false);
  });

  it("rejects a result tree nested deeper than MAX_RESULT_DEPTH", () => {
    const nest = (depth: number): TestResult => ({ name: "n", status: "passed", durationMs: 0, ...(depth > 0 && { children: [nest(depth - 1)] }) });
    expect(isAgentMessage({ type: "test-finished", suite: "s", path: [], result: nest(MAX_RESULT_DEPTH) })).toBe(true);
    expect(isAgentMessage({ type: "test-finished", suite: "s", path: [], result: nest(MAX_RESULT_DEPTH + 1) })).toBe(false);
  });
});

describe("isRunSummary", () => {
  const summary = {
    total: 1,
    passed: 0,
    failed: 1,
    skipped: 0,
    durationMs: 2,
    testSuitesResults: [{ name: "s", status: "failed", testResult: result }],
  };

  it("accepts a summary, also of an aborted run", () => {
    expect(isRunSummary(summary)).toBe(true);
    expect(isRunSummary({ ...summary, incomplete: 1, aborted: { reason: "crashed", message: "m" } })).toBe(true);
  });

  it.each([null, {}, { ...summary, total: "1" }, { ...summary, testSuitesResults: [{}] }, { ...summary, aborted: { reason: "x", message: "m" } }])(
    "rejects %j",
    (value) => {
      expect(isRunSummary(value)).toBe(false);
    },
  );
});
