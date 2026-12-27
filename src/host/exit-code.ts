import type { RunSummary } from "./protocol.js";

export function exitCodeFor(summary: Pick<RunSummary, "total" | "failed" | "aborted">): number {
  // Skipped tests count, so a total of 0 means that no file had a test.
  return summary.failed > 0 || summary.aborted !== undefined || summary.total === 0 ? 1 : 0;
}
