import { logger } from "../logger.js";
import type { TestError, TestResult, TestStatus, TestSuiteResult } from "../protocol.js";
import { escapeControlChars as safe } from "../sanitize.js";
import { formatErrorDiff } from "./diff.js";

export const STATUS_SYMBOLS: Record<TestStatus, string> = {
  passed: "✅",
  failed: "❌",
  skipped: "➖",
};

// Strip GumJS's leading "ErrorName: message" line so it isn't printed twice.
export function stackFrames(stack: string, message: string): string {
  const name = /^[A-Za-z_$][\w$.]*(?=:|\n|$)/.exec(stack)?.[0];
  const headers = name === undefined ? [message] : [`${name}: ${message}`, ...(message === "" ? [name] : []), message];
  for (const header of headers) {
    if (stack === header) return "";
    if (stack.startsWith(`${header}\n`)) return stack.slice(header.length + 1);
  }
  return stack;
}

export function formatError(error: TestError, indent: string): string[] {
  const lines = [`${indent}Error: ${safe(error.message)}`];
  const diff = formatErrorDiff(error);
  if (diff.length > 0) {
    lines.push(diff.map((line) => (line === "" ? "" : `${indent}${line}`)).join("\n"));
  }
  const frames = error.stack ? safe(stackFrames(error.stack, error.message)) : "";
  if (frames) {
    lines.push(`${indent}${frames.replace(/\n(?!\n|$)/g, `\n${indent}`)}`);
  }
  return lines;
}

function formatTestResult(node: TestResult, depth: number, lines: string[]): void {
  const indent = "  ".repeat(depth);
  const symbol = STATUS_SYMBOLS[node.status] || "?";

  lines.push(`${indent}${symbol} ${safe(node.name)} (${node.durationMs}ms)`);

  if (node.error) lines.push(...formatError(node.error, "  ".repeat(depth + 1)));

  for (const child of node.children ?? []) {
    formatTestResult(child, depth + 1, lines);
  }
}

export function formatTestSuiteResult(suite: TestSuiteResult): string {
  const symbol = STATUS_SYMBOLS[suite.status] || "?";
  const lines = [`${symbol} Test suite "${safe(suite.name)}" ${suite.status}:`];
  if (suite.testResult) formatTestResult(suite.testResult, 1, lines);
  return lines.join("\n");
}

export function warnIfWithoutResults(suite: TestSuiteResult): void {
  if (!suite.testResult && suite.status !== "skipped") {
    logger.warn(`No results for test suite "${suite.name}".`);
  }
}

// Print errors on the same stream as suite headers so CI logs don't interleave stdout and stderr out of order.
export function printTestSuiteResult(suite: TestSuiteResult): void {
  console.log(formatTestSuiteResult(suite));
  warnIfWithoutResults(suite);
}
