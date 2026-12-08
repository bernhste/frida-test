import type { RunSummary } from "./protocol.js";

export function exitCodeFor(summary: Pick<RunSummary, "failed">): number {
  return summary.failed > 0 ? 1 : 0;
}
