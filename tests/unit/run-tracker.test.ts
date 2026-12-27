import { describe, expect, it } from "@jest/globals";
import type { AgentMessage } from "../../src/host/protocol.js";
import { RunTracker } from "../../src/host/run-tracker.js";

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

  it("counts the tests that the plan says are skipped as skipped, in the running suite and in those that didn't start", () => {
    const { summary } = track(
      {
        type: "run-started",
        suites: [
          { name: "a", tests: 5, skipped: 2 },
          { name: "b", tests: 4, skipped: 1 },
          { name: "c", tests: 3, skipped: 3 },
        ],
      },
      { type: "test-suite-started", name: "a" },
      { type: "test-finished", suite: "a", path: ["a", "s"], result: { name: "s", status: "skipped", durationMs: 0 } },
      { type: "step-started", suite: "a", path: ["a", "t"], step: "test", timeoutMs: 5 },
    ).abort(crash);
    expect(summary).toMatchObject({ total: 12, passed: 0, failed: 6, skipped: 6, incomplete: 5 });
    expect(summary.testSuitesResults.map(({ name, status }) => [name, status])).toEqual([
      ["a", "failed"],
      ["b", "failed"],
      ["c", "skipped"],
    ]);
    expect(summary.testSuitesResults[0].testResult?.children?.at(-1)?.name).toBe("2 test(s) not run");
  });

  it("counts a suite once that started but had no test yet", () => {
    const { summary } = track({ type: "run-started", suites: [{ name: "a", tests: 2 }] }, { type: "test-suite-started", name: "a" }).abort(crash);
    expect(summary).toMatchObject({ total: 2, failed: 2, incomplete: 2 });
    expect(summary.testSuitesResults).toMatchObject([{ name: "a", status: "failed", testResult: { children: [{ name: "2 test(s) not run" }] } }]);
  });

  it("counts what is added to a suite before it is counted", () => {
    const passed = { name: "t", status: "passed" as const, durationMs: 1 };
    const { summary } = track(
      { type: "run-started", suites: [{ name: "a", tests: 1 }] },
      { type: "test-suite-started", name: "a" },
      { type: "test-finished", suite: "a", path: ["a", "t"], result: passed },
    ).abort(crash, (suite) => {
      const [test] = suite.testResult?.children ?? [];
      if (test !== undefined) test.status = "failed";
    });
    expect(summary).toMatchObject({ total: 1, passed: 0, failed: 1 });
    expect(passed.status).toBe("passed");
  });
});
