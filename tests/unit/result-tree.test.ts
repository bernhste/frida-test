import { describe, expect, it } from "@jest/globals";
import type { TestResult, TestStatus } from "../../src/host/protocol.js";
import { countResult, countSuites, didRun, leavesOf } from "../../src/host/result-tree.js";

const leaf = (name: string, status: TestStatus, message?: string): TestResult => ({
  name,
  status,
  durationMs: 0,
  ...(message !== undefined && { error: { message } }),
});
const group = (name: string, status: TestStatus, children: TestResult[], message?: string): TestResult => ({
  ...leaf(name, status, message),
  children,
});
const paths = (result: TestResult) => leavesOf(result).map(({ path }) => path.join("/"));

describe("countResult", () => {
  it("counts the tests at any depth", () => {
    const tree = group("d", "failed", [leaf("a", "passed"), leaf("b", "skipped"), group("e", "failed", [leaf("c", "failed")])]);
    expect(countResult(tree)).toEqual({ total: 3, passed: 1, failed: 1, skipped: 1 });
    expect(countResult(group("d", "passed", []))).toEqual({ total: 0, passed: 0, failed: 0, skipped: 0 });
  });

  it("counts a describe() that failed only if nothing below it did", () => {
    expect(countResult(group("d", "failed", [], "threw"))).toEqual({ total: 1, passed: 0, failed: 1, skipped: 0 });
    expect(countResult(group("d", "failed", [leaf("a", "skipped")], "threw"))).toEqual({ total: 2, passed: 0, failed: 1, skipped: 1 });
    expect(countResult(group("d", "failed", [leaf("a", "failed")], "threw"))).toEqual({ total: 1, passed: 0, failed: 1, skipped: 0 });
    expect(countResult(group("d", "failed", [leaf("a", "passed")]))).toEqual({ total: 2, passed: 1, failed: 1, skipped: 0 });
  });
});

describe("countSuites", () => {
  it("adds up suites, and counts one without a result by its status", () => {
    expect(
      countSuites([
        { name: "a", status: "passed", testResult: group("a", "passed", [leaf("t", "passed"), leaf("u", "passed")]) },
        { name: "b", status: "skipped" },
      ]),
    ).toEqual({ total: 3, passed: 2, failed: 0, skipped: 1 });
  });

  it("never loses a failed suite, whatever its tree says", () => {
    expect(countSuites([{ name: "a", status: "failed", testResult: leaf("a", "passed") }]).failed).toBe(1);
  });
});

describe("leavesOf", () => {
  it("lists one result for each that countResult() counts", () => {
    expect(paths(group("d", "failed", [leaf("a", "passed"), group("e", "failed", [leaf("c", "failed")])]))).toEqual(["d/a", "d/e/c"]);
    expect(paths(group("d", "failed", [group("e", "failed", [], "threw")]))).toEqual(["d/e"]);
    expect(paths(group("d", "failed", [leaf("a", "skipped")], "threw"))).toEqual(["d", "d/a"]);
    expect(paths(group("d", "passed", []))).toEqual([]);
  });
});

describe("didRun", () => {
  it("tells the tests that ran from those that were skipped or failed with their describe()", () => {
    expect(didRun(leaf("t", "passed"))).toBe(true);
    expect(didRun(leaf("t", "failed", "boom"))).toBe(true);
    expect(didRun(leaf("t", "skipped"))).toBe(false);
    expect(didRun(leaf("t", "failed", 'parent suite "a\nb" failed before this test could run'))).toBe(false);
  });
});
