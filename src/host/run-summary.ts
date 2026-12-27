import type { RunSummary, TestSuiteResult } from "./protocol.js";
import { escapeControlChars } from "./sanitize.js";

export function mergeRunSummaries(summaries: RunSummary[]): RunSummary {
  const merged: RunSummary = { total: 0, passed: 0, failed: 0, skipped: 0, durationMs: 0, testSuitesResults: [] };
  for (const summary of summaries) {
    merged.total += summary.total;
    merged.passed += summary.passed;
    merged.failed += summary.failed;
    merged.skipped += summary.skipped;
    merged.durationMs += summary.durationMs;
    merged.testSuitesResults.push(...summary.testSuitesResults);
    if (summary.incomplete !== undefined) merged.incomplete = (merged.incomplete ?? 0) + summary.incomplete;
    if (summary.aborted !== undefined) merged.aborted ??= summary.aborted;
  }
  return merged;
}

// How many tests the file has isn't known, so it counts as one.
export function notRunFileSummary(name: string, reason: Error): RunSummary {
  const summary = failedFileSummary(name, new Error(`Not run: ${reason.message}`));
  const [{ testResult }] = summary.testSuitesResults;
  if (testResult !== undefined) testResult.failureReason = "incomplete";
  return { ...summary, incomplete: 1, aborted: { reason: "timeout", message: reason.message } };
}

export function failedFileSummary(name: string, error: unknown, durationMs: number = 0): RunSummary {
  const message = escapeControlChars(error instanceof Error ? error.message : String(error));
  const suite: TestSuiteResult = {
    name,
    status: "failed",
    testResult: { name, status: "failed", durationMs, error: { message } },
  };
  return { total: 1, passed: 0, failed: 1, skipped: 0, durationMs, testSuitesResults: [suite] };
}
