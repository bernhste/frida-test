import { logger } from "../logger.js";
import { type TestResult, type TestStatus, type TestSuiteResult } from "../protocol.js";
import { escapeControlChars as safe } from "../sanitize.js";
import { formatErrorDiff } from "./diff.js";

export const STATUS_SYMBOLS: Record<TestStatus, string> = {
  passed: "✅",
  failed: "❌",
  skipped: "➖",
};

/**
 * `stack` without its leading lines that repeat `message`, which is printed above it: GumJS stacks start with it, after
 * the error's name (`Error: ...`, `AssertionError: ...`). A stack that does not start with the message is kept whole.
 */
export function stackFrames(stack: string, message: string): string {
  const name = /^[A-Za-z_$][\w$.]*(?=:|\n|$)/.exec(stack)?.[0];
  const headers = name === undefined ? [message] : [`${name}: ${message}`, ...(message === "" ? [name] : []), message];
  for (const header of headers) {
    if (stack === header) return "";
    if (stack.startsWith(`${header}\n`)) return stack.slice(header.length + 1);
  }
  return stack;
}

function formatTestResult(node: TestResult, depth: number, lines: string[]): void {
  const indent = "  ".repeat(depth);
  const symbol = STATUS_SYMBOLS[node.status] || "?";

  lines.push(`${indent}${symbol} ${safe(node.name)} (${node.durationMs}ms)`);

  if (node.error) {
    const errorIndent = "  ".repeat(depth + 1);
    lines.push(`${errorIndent}Error: ${safe(node.error.message)}`);
    const diff = formatErrorDiff(node.error);
    if (diff.length > 0) {
      lines.push(diff.map((line) => (line === "" ? "" : `${errorIndent}${line}`)).join("\n"));
    }
    const frames = node.error.stack ? safe(stackFrames(node.error.stack, node.error.message)) : "";
    if (frames) {
      lines.push(`${errorIndent}${frames.replace(/\n/g, `\n${errorIndent}`)}`);
    }
  }

  for (const child of node.children ?? []) {
    formatTestResult(child, depth + 1, lines);
  }
}

/**
 * A suite's header and its tree of results, each failed test followed by its error, diff and stack frames. Text from the
 * agent is escaped (see `escapeControlChars`).
 */
export function formatTestSuiteResult(suite: TestSuiteResult): string {
  const symbol = STATUS_SYMBOLS[suite.status] || "?";
  const lines = [`${symbol} Test suite "${safe(suite.name)}" ${suite.status}:`];
  if (suite.testResult) formatTestResult(suite.testResult, 1, lines);
  return lines.join("\n");
}

/**
 * Prints a suite as one block to stdout, errors included: printed to stdout and stderr, which CI logs merge in no fixed
 * order, an error could show up above its suite's header or between unrelated tests. stderr is left to the logger's
 * warnings. (With `--reporter ndjson`, `console.log` writes to stderr, so the block stays in one piece there too.)
 */
export function printTestSuiteResult(suite: TestSuiteResult): void {
  console.log(formatTestSuiteResult(suite));
  if (!suite.testResult && suite.status !== "skipped") {
    logger.warn(`No results for test suite "${suite.name}".`);
  }
}
