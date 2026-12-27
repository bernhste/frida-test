import { describe, expect, it } from "@jest/globals";
import type { RunSummary } from "../../src/host/protocol.js";
import { failedFileSummary, mergeRunSummaries, notRunFileSummary } from "../../src/host/run-summary.js";

const suite = (name: string) => ({ name, status: "passed" as const });

describe("mergeRunSummaries", () => {
  it("returns an empty summary for no runs", () => {
    expect(mergeRunSummaries([])).toEqual({ total: 0, passed: 0, failed: 0, skipped: 0, durationMs: 0, testSuitesResults: [] });
  });

  it("adds up counts and durations and keeps suites in order, without abort fields when no run was aborted", () => {
    const a: RunSummary = { total: 2, passed: 1, failed: 1, skipped: 0, durationMs: 5, testSuitesResults: [suite("a")] };
    const b: RunSummary = { total: 3, passed: 1, failed: 0, skipped: 2, durationMs: 7, testSuitesResults: [suite("b"), suite("c")] };
    const merged = mergeRunSummaries([a, b]);
    expect(merged).toEqual({ total: 5, passed: 2, failed: 1, skipped: 2, durationMs: 12, testSuitesResults: [suite("a"), suite("b"), suite("c")] });
    expect(merged).not.toHaveProperty("aborted");
    expect(merged).not.toHaveProperty("incomplete");
  });

  it("sums not-run tests and keeps the first abort", () => {
    const base = { total: 1, passed: 0, failed: 1, skipped: 0, durationMs: 1, testSuitesResults: [] };
    const merged = mergeRunSummaries([
      { ...base, incomplete: 2, aborted: { reason: "crashed", message: "first" } },
      base,
      { ...base, incomplete: 3, aborted: { reason: "timeout", message: "second" } },
    ]);
    expect(merged.incomplete).toBe(5);
    expect(merged.aborted).toEqual({ reason: "crashed", message: "first" });
  });
});

describe("notRunFileSummary", () => {
  it("reports the file as one test that didn't run, of an aborted run", () => {
    expect(notRunFileSummary("a.test.ts", new Error("timed out"))).toMatchObject({
      total: 1,
      failed: 1,
      incomplete: 1,
      aborted: { reason: "timeout", message: "timed out" },
      testSuitesResults: [
        { name: "a.test.ts", status: "failed", testResult: { failureReason: "incomplete", error: { message: "Not run: timed out" } } },
      ],
    });
  });
});

describe("failedFileSummary", () => {
  it("reports the file as one failed suite with the error's message", () => {
    expect(failedFileSummary("tests/a.test.ts", new Error("Error: boom\n    at a.test.ts:3"), 4)).toEqual({
      total: 1,
      passed: 0,
      failed: 1,
      skipped: 0,
      durationMs: 4,
      testSuitesResults: [
        {
          name: "tests/a.test.ts",
          status: "failed",
          testResult: { name: "tests/a.test.ts", status: "failed", durationMs: 4, error: { message: "Error: boom\n    at a.test.ts:3" } },
        },
      ],
    });
    expect(failedFileSummary("f", "plain").testSuitesResults[0].testResult?.error).toEqual({ message: "plain" });
  });
});
