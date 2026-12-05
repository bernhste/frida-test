import { logger } from "../logger.js";
import { type TestResult, type TestStatus, type TestSuiteResult } from "../protocol.js";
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

function printTestResult(node: TestResult, depth: number = 0): void {
  const indent = "  ".repeat(depth);
  const symbol = STATUS_SYMBOLS[node.status] || "?";

  console.log(`${indent}${symbol} ${node.name} (${node.durationMs}ms)`);

  if (node.error) {
    const errorIndent = "  ".repeat(depth + 1);
    console.error(`${errorIndent}Error: ${node.error.message}`);
    const diff = formatErrorDiff(node.error);
    if (diff.length > 0) {
      console.error(diff.map((line) => (line === "" ? "" : `${errorIndent}${line}`)).join("\n"));
    }
    const frames = node.error.stack ? stackFrames(node.error.stack, node.error.message) : "";
    if (frames) {
      console.error(`${errorIndent}${frames.replace(/\n/g, `\n${errorIndent}`)}`);
    }
  }

  if (node.children && node.children.length > 0) {
    for (const child of node.children) {
      printTestResult(child, depth + 1);
    }
  }
}

export function printTestSuiteResult(suite: TestSuiteResult): void {
  const symbol = STATUS_SYMBOLS[suite.status] || "?";
  console.log(`${symbol} Test suite "${suite.name}" ${suite.status}:`);

  if (suite.testResult) {
    printTestResult(suite.testResult, 1);
  } else if (suite.status !== "skipped") {
    logger.warn(`No results for test suite "${suite.name}".`);
  }
}
