import type { RunSummary } from "./protocol.js";

/**
 * Determines the process exit code for a completed run.
 *
 * Returns 0 when every test passed (including when there are 0 tests), and 1 when at least one
 * test failed. Split out of cli-frida-test.ts so it can be unit tested without importing (and
 * thereby executing) the CLI's top-level main() call.
 */
export function exitCodeFor(runSummary: Pick<RunSummary, "failed">): number {
  return runSummary.failed > 0 ? 1 : 0;
}
