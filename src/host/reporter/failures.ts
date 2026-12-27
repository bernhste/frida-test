import type { OutputEntry, TestResult, TestSuiteResult } from "../protocol.js";
import { escapeControlChars as safe } from "../sanitize.js";
import { failedWithParent, leavesOf } from "../result-tree.js";
import { formatError, STATUS_SYMBOLS, warnIfWithoutResults } from "./console.js";

const INDENT = "  ";

function formatOutputEntry({ level, text }: OutputEntry): string {
  const line = level === "info" ? text : `[${level}] ${text}`;
  return `${INDENT}${INDENT}${safe(line).replace(/\n/g, `\n${INDENT}${INDENT}`)}`;
}

function formatFailure(node: TestResult, path: readonly string[]): string {
  const lines = [`${STATUS_SYMBOLS.failed} ${safe(path.join(" \u203a "))} (${node.durationMs}ms)`];
  if (node.error) lines.push(...formatError(node.error, INDENT));
  const failedWithIt = leavesOf(node).filter(({ result }) => failedWithParent(result)).length;
  if (failedWithIt > 0) lines.push(`${INDENT}${failedWithIt} test(s) of it failed with it`);
  if (node.output !== undefined && node.output.length > 0) {
    lines.push(`${INDENT}Output:`, ...node.output.map(formatOutputEntry));
  }
  return lines.join("\n");
}

function onlyFailedWithParent(node: TestResult): boolean {
  if (node.children !== undefined && node.error !== undefined && !failedWithParent(node)) return false;
  return leavesOf(node).every(({ result }) => result.status !== "failed" || failedWithParent(result));
}

// A describe with an error of its own (it threw, or its beforeAll did) stands for its tests, which all carry the same generated error,
// but not for its hooks.
function collectFailures(node: TestResult, parentPath: readonly string[], failures: string[], parentFailed: boolean = false): void {
  if (node.status !== "failed" || (parentFailed && onlyFailedWithParent(node))) return;
  const path = [...parentPath, node.name];
  const before = failures.length;
  const failedItself = node.children === undefined || node.error !== undefined;
  if (failedItself) failures.push(formatFailure(node, path));
  for (const child of node.children ?? []) collectFailures(child, path, failures, parentFailed || failedItself);
  if (failures.length === before) failures.push(formatFailure(node, path));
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
