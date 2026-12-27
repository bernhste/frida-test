import type { RunSummary } from "./protocol.js";

export function exitCodeFor(summary: Pick<RunSummary, "failed" | "aborted">): number {
  return summary.failed > 0 || summary.aborted !== undefined ? 1 : 0;
}
