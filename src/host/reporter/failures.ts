import type { OutputEntry, TestResult, TestSuiteResult } from "../protocol.js";
import { escapeControlChars as safe } from "../sanitize.js";
import { formatError, STATUS_SYMBOLS, warnIfWithoutResults } from "./console.js";

const INDENT = "  ";

function countTests(node: TestResult): number {
  if (node.children === undefined) return 1;
  return node.children.reduce((count, child) => count + countTests(child), 0);
}

function formatOutputEntry({ level, text }: OutputEntry): string {
  const line = level === "info" ? text : `[${level}] ${text}`;
  return `${INDENT}${INDENT}${safe(line).replace(/\n/g, `\n${INDENT}${INDENT}`)}`;
}

function formatFailure(node: TestResult, path: readonly string[]): string {
  const lines = [`${STATUS_SYMBOLS.failed} ${safe(path.join(" \u203a "))} (${node.durationMs}ms)`];
  if (node.error) lines.push(...formatError(node.error, INDENT));
  if (node.children !== undefined && node.children.length > 0) {
    lines.push(`${INDENT}${countTests(node)} test(s) of it failed with it`);
  }
  if (node.output !== undefined && node.output.length > 0) {
    lines.push(`${INDENT}Output:`, ...node.output.map(formatOutputEntry));
  }
  return lines.join("\n");
}

// A describe with an error of its own (it threw, or its beforeAll did) stands for its tests, which all carry the same generated error.
function collectFailures(node: TestResult, parentPath: readonly string[], failures: string[]): void {
  if (node.status !== "failed") return;
  const path = [...parentPath, node.name];
  if (node.children === undefined || node.error !== undefined) {
    failures.push(formatFailure(node, path));
    return;
  }
  for (const child of node.children) collectFailures(child, path, failures);
}

export function formatSuiteFailures(suite: TestSuiteResult): string[] {
  if (suite.status !== "failed") return [];
  const failures: string[] = [];
  if (suite.testResult !== undefined) collectFailures(suite.testResult, [], failures);
  if (failures.length === 0) failures.push(`${STATUS_SYMBOLS.failed} Test suite "${safe(suite.name)}" failed`);
  return failures;
}

export function printSuiteFailures(suite: TestSuiteResult): void {
  for (const failure of formatSuiteFailures(suite)) console.log(`${failure}\n`);
  warnIfWithoutResults(suite);
}
