import { describe, expect, it } from "@jest/globals";
import type { AgentMessage } from "../../src/host/protocol.js";
import { RunTracker, countResult } from "../../src/host/run-tracker.js";

const crash = { reason: "crashed", message: "the target detached (process-terminated)" } as const;

function track(...messages: AgentMessage[]): RunTracker {
  let now = 0;
  const tracker = new RunTracker(() => (now += 10));
  for (const message of messages) tracker.onMessage(message);
  return tracker;
}

describe("RunTracker", () => {
  it("has no current step until one starts, and forgets it when its test finishes", () => {
    const step: AgentMessage = { type: "step-started", suite: "s", path: ["s", "t"], step: "test", timeoutMs: 5 };
    const tracker = track({ type: "test-suite-started", name: "s" }, step);
    expect(tracker.currentStep).toEqual(step);
    tracker.onMessage({ type: "test-finished", suite: "s", path: ["s", "t"], result: { name: "t", status: "passed", durationMs: 1 } });
    expect(tracker.currentStep).toBeUndefined();
  });

  it("reports a crash in a root beforeAll hook as its own suite, and every suite as not run", () => {
    const { summary, synthesizedSuites } = track(
      {
        type: "run-started",
        suites: [
          { name: "a", tests: 2 },
          { name: "b", tests: 1 },
        ],
      },
      { type: "step-started", path: [], step: "beforeAll", timeoutMs: 5 },
    ).abort(crash);

    expect(synthesizedSuites.map((suite) => suite.name)).toEqual(["beforeAll hook", "a", "b"]);
    expect(synthesizedSuites[0].testResult).toMatchObject({
      failureReason: "crashed",
      error: { message: expect.stringContaining("beforeAll hook") },
    });
    expect(summary).toMatchObject({ total: 4, passed: 0, failed: 4, incomplete: 3, aborted: crash, durationMs: 10 });
  });

  it("reports a crash in a describe's beforeAll as a hook entry under that describe", () => {
    const { summary } = track(
      { type: "run-started", suites: [{ name: "a", tests: 2 }] },
      { type: "test-suite-started", name: "a" },
      { type: "step-started", suite: "a", path: ["a", "inner"], step: "beforeAll", timeoutMs: 5 },
    ).abort(crash);

    expect(summary.testSuitesResults[0].testResult).toMatchObject({
      name: "a",
      status: "failed",
      children: [
        { name: "inner", status: "failed", children: [{ name: "beforeAll hook", failureReason: "crashed" }] },
        { name: "2 test(s) not run", failureReason: "incomplete" },
      ],
    });
    expect(summary).toMatchObject({ total: 3, failed: 3, incomplete: 2 });
  });

  it("reports a crashed top-level test as the whole suite", () => {
    const { summary } = track(
      { type: "run-started", suites: [{ name: "solo", tests: 1 }] },
      { type: "test-suite-started", name: "solo" },
      { type: "step-started", suite: "solo", path: ["solo"], step: "test", timeoutMs: 5 },
    ).abort(crash);

    expect(summary.testSuitesResults[0].testResult).toEqual({
      name: "solo",
      status: "failed",
      durationMs: 0,
      failureReason: "crashed",
      error: { message: `${crash.message} (while running the test)` },
    });
    expect(summary).toMatchObject({ total: 1, failed: 1, incomplete: 0 });
  });

  it("keeps a skipped-only describe skipped in a partial tree", () => {
    const { summary } = track(
      { type: "run-started", suites: [{ name: "a", tests: 2 }] },
      { type: "test-suite-started", name: "a" },
      { type: "test-finished", suite: "a", path: ["a", "d", "x"], result: { name: "x", status: "skipped", durationMs: 0 } },
      { type: "step-started", suite: "a", path: ["a", "y"], step: "afterEach", timeoutMs: 5 },
    ).abort(crash);

    expect(summary.testSuitesResults[0].testResult?.children?.[0]).toMatchObject({ name: "d", status: "skipped" });
    expect(summary).toMatchObject({ total: 2, skipped: 1, failed: 1, incomplete: 0 });
  });

  it("reports a run aborted before the agent sent its plan", () => {
    const { summary } = track().abort({ reason: "timeout", message: "stuck" });
    expect(summary.testSuitesResults).toEqual([
      { name: "(run did not start)", status: "failed", testResult: expect.objectContaining({ failureReason: "timeout" }) },
    ]);
    expect(summary).toMatchObject({ total: 1, failed: 1, incomplete: 0 });
  });

  it("fails a run that was aborted after its last test, or between the last test and the end of its suite", () => {
    const passed = { name: "t", status: "passed" as const, durationMs: 1 };
    const messages: AgentMessage[] = [
      { type: "run-started", suites: [{ name: "a", tests: 1 }] },
      { type: "test-suite-started", name: "a" },
      { type: "test-finished", suite: "a", path: ["a", "t"], result: passed },
      {
        type: "test-suite-finished",
        name: "a",
        result: { name: "a", status: "passed", testResult: { name: "a", status: "passed", durationMs: 1, children: [passed] } },
      },
    ];
    for (const received of [messages, messages.slice(0, 3)]) {
      const { summary, synthesizedSuites } = track(...received).abort(crash);
      expect(summary).toMatchObject({ total: 2, passed: 1, failed: 1, incomplete: 0, aborted: crash });
      expect(synthesizedSuites.at(-1)).toEqual({
        name: "(run did not finish)",
        status: "failed",
        testResult: { name: "(run did not finish)", status: "failed", durationMs: 0, failureReason: "crashed", error: { message: crash.message } },
      });
    }
  });

  it("tells suites with the same name apart", () => {
    const suites = [1, 2, 4].map((tests) => ({ name: "same", tests }));
    const finished: AgentMessage = {
      type: "test-suite-finished",
      name: "same",
      result: { name: "same", status: "passed", testResult: { name: "same", status: "passed", durationMs: 1 } },
    };
    const messages: AgentMessage[] = [{ type: "run-started", suites }, { type: "test-suite-started", name: "same" }, finished];
    expect(track(...messages).abort(crash).summary).toMatchObject({ total: 7, passed: 1, failed: 6, incomplete: 6 });

    const inSecond = track(
      ...messages,
      { type: "test-suite-started", name: "same" },
      { type: "test-finished", suite: "same", path: ["same", "t"], result: { name: "t", status: "passed", durationMs: 1 } },
    ).abort(crash);
    expect(inSecond.summary).toMatchObject({ total: 7, passed: 2, failed: 5, incomplete: 5 });
    expect(inSecond.synthesizedSuites).toHaveLength(2);
  });

  it("keeps finished suites as the agent reported them", () => {
    const result = {
      name: "a",
      status: "failed" as const,
      testResult: { name: "a", status: "failed" as const, durationMs: 1, error: { message: "x" } },
    };
    const { summary, synthesizedSuites } = track(
      { type: "run-started", suites: [{ name: "a", tests: 1 }] },
      { type: "test-suite-started", name: "a" },
      { type: "test-suite-finished", name: "a", result },
      { type: "run-finished" },
    ).abort(crash);
    expect(synthesizedSuites).toEqual([]);
    expect(summary.testSuitesResults).toEqual([result]);
    expect(summary).toMatchObject({ total: 1, failed: 1, incomplete: 0 });
  });
});

describe("countResult", () => {
  it("counts leaves, and an empty describe only when it failed", () => {
    expect(countResult({ name: "d", status: "passed", durationMs: 0, children: [] })).toEqual({ total: 0, passed: 0, failed: 0, skipped: 0 });
    expect(countResult({ name: "d", status: "failed", durationMs: 0, children: [] })).toEqual({ total: 1, passed: 0, failed: 1, skipped: 0 });
    expect(
      countResult({
        name: "d",
        status: "failed",
        durationMs: 0,
        children: [
          { name: "a", status: "passed", durationMs: 0 },
          { name: "b", status: "skipped", durationMs: 0 },
          { name: "e", status: "failed", durationMs: 0, children: [{ name: "c", status: "failed", durationMs: 0 }] },
        ],
      }),
    ).toEqual({ total: 3, passed: 1, failed: 1, skipped: 1 });
  });
});
