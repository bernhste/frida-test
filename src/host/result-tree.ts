import type { TestResult, TestStatus, TestSuiteResult } from "./protocol.js";

export interface Counts {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
}

export const ZERO_COUNTS: Counts = { total: 0, passed: 0, failed: 0, skipped: 0 };

export function addCounts(a: Counts, b: Counts): Counts {
  return { total: a.total + b.total, passed: a.passed + b.passed, failed: a.failed + b.failed, skipped: a.skipped + b.skipped };
}

export function countStatus(status: TestStatus, tests: number = 1): Counts {
  return { ...ZERO_COUNTS, total: tests, [status]: tests };
}

const hasFailed = (result: TestResult): boolean => result.status === "failed" || result.error !== undefined;

// A describe() that failed although nothing below it did, e.g. as it threw, counts as one more failure.
export function countResult(result: TestResult): Counts {
  if (result.children === undefined) return countStatus(result.status);
  const counts = result.children.map(countResult).reduce(addCounts, ZERO_COUNTS);
  return hasFailed(result) && counts.failed === 0 ? addCounts(counts, countStatus("failed")) : counts;
}

export function countSuites(suites: readonly TestSuiteResult[]): Counts {
  return suites
    .map(({ status, testResult }) => {
      const counts = testResult === undefined ? countStatus(status) : countResult(testResult);
      return status === "failed" && counts.failed === 0 ? addCounts(counts, countStatus("failed")) : counts;
    })
    .reduce(addCounts, ZERO_COUNTS);
}

export interface Leaf {
  path: string[];
  result: TestResult;
}

// The results that countResult() counts, one each.
export function leavesOf(result: TestResult, parentPath: readonly string[] = []): Leaf[] {
  const path = [...parentPath, result.name];
  if (result.children === undefined) return [{ path, result }];
  const leaves = result.children.flatMap((child) => leavesOf(child, path));
  return hasFailed(result) && !leaves.some((leaf) => leaf.result.status === "failed") ? [{ path, result }, ...leaves] : leaves;
}

const FAILED_WITH_PARENT = /^parent suite "[^]*" failed before this test could run$/;

export function failedWithParent(result: TestResult): boolean {
  return result.error !== undefined && FAILED_WITH_PARENT.test(result.error.message);
}

export function didRun(result: TestResult): boolean {
  return result.status !== "skipped" && !failedWithParent(result);
}
