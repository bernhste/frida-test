import chalk from "chalk";
import { exitCodeFor } from "../exit-code.js";
import type { RunSummary } from "../protocol.js";
import { escapeControlChars as safe } from "../sanitize.js";
import { STATUS_SYMBOLS } from "./console.js";

function formatDuration(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(2)}s`;
}

function formatCount(passed: number, failed: number, skipped: number, total: number, incomplete: number = 0): string {
  const parts: string[] = [];
  if (passed > 0) parts.push(chalk.green(`${passed} passed`));
  if (failed > 0) parts.push(chalk.red(incomplete > 0 ? `${failed} failed (${incomplete} not run)` : `${failed} failed`));
  if (skipped > 0) parts.push(chalk.yellow(`${skipped} skipped`));
  parts.push(`${total} total`);
  return parts.join(", ");
}

function formatVerdict(summary: RunSummary): string {
  const { passed, failed, skipped, aborted } = summary;
  if (exitCodeFor(summary) !== 0) {
    const reason = failed > 0 ? `${failed} test(s) failed` : aborted !== undefined ? "The run was aborted" : "No test ran";
    return `${chalk.bgRed.black.bold(" FAIL ")} ${chalk.red(reason)}`;
  }
  if (passed === 0) return `${chalk.bgYellow.black.bold(" SKIP ")} ${chalk.yellow(`No test ran, ${skipped} skipped`)}`;
  return `${chalk.bgGreen.black.bold(" PASS ")} ${chalk.green("All tests passed")}`;
}

export interface SummaryOptions {
  failuresOnly?: boolean;
}

export function printSummary(summary: RunSummary, { failuresOnly = false }: SummaryOptions = {}): void {
  const { total, passed, failed, skipped, durationMs, testSuitesResults, incomplete, aborted } = summary;
  const suitePassed = testSuitesResults.filter((s) => s.status === "passed").length;
  const suiteFailed = testSuitesResults.filter((s) => s.status === "failed").length;
  const suiteSkipped = testSuitesResults.filter((s) => s.status === "skipped").length;

  if (!failuresOnly) {
    console.log();
    console.log("------------------------------------------------------------------------------");
    console.log();
    console.log(chalk.bold("Test Suites"));
    for (const suite of testSuitesResults) {
      const symbol = STATUS_SYMBOLS[suite.status] || "?";
      console.log(`  ${symbol} ${safe(suite.name)}`);

      if (suite.status === "failed" && suite.testResult?.error?.message) {
        for (const line of safe(suite.testResult.error.message).split("\n")) {
          console.log(chalk.red(`      ${line}`));
        }
      }
    }
    console.log();
  }

  if (aborted) {
    console.log(chalk.red.bold(`Run aborted (${aborted.reason}): `) + chalk.red(safe(aborted.message)));
    console.log();
  }

  console.log(chalk.bold("Summary"));
  console.log(`  Suites:   ${formatCount(suitePassed, suiteFailed, suiteSkipped, testSuitesResults.length)}`);
  console.log(`  Tests:    ${formatCount(passed, failed, skipped, total, incomplete)}`);
  console.log(`  Duration: ${formatDuration(durationMs)}`);
  console.log();

  console.log(formatVerdict(summary));
  console.log();
}
