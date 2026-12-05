import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunSummary, TestSuiteResult } from "../../src/host/protocol.js";
import { printTestSuiteResult, STATUS_SYMBOLS } from "../../src/host/reporter/console.js";
import { writeRunSummaryJson } from "../../src/host/reporter/json.js";
import { printSummary } from "../../src/host/reporter/summary.js";

let log: jest.SpiedFunction<typeof console.log>;
let err: jest.SpiedFunction<typeof console.log>;
const out = (spy: typeof log) => spy.mock.calls.map((c) => c.join(" ")).join("\n");
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const strip = (s: string) => s.replace(ANSI, "");

beforeEach(() => {
  log = jest.spyOn(console, "log").mockImplementation(() => {});
  err = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe("printTestSuiteResult", () => {
  it("prints nested results with indentation, errors and stacks", () => {
    const suite: TestSuiteResult = {
      name: "s",
      status: "failed",
      testResult: {
        name: "root",
        status: "failed",
        durationMs: 5,
        children: [
          { name: "ok", status: "passed", durationMs: 1 },
          { name: "bad", status: "failed", durationMs: 2, error: { message: "boom", stack: "a\nb" } },
        ],
      },
    };
    printTestSuiteResult(suite);
    const lines = log.mock.calls.map((c) => c[0]);
    expect(lines[0]).toBe(`${STATUS_SYMBOLS.failed} Test suite "s" failed:`);
    expect(lines[1]).toBe(`  ${STATUS_SYMBOLS.failed} root (5ms)`);
    expect(lines).toContain(`    ${STATUS_SYMBOLS.passed} ok (1ms)`);
    expect(lines).toContain(`    ${STATUS_SYMBOLS.failed} bad (2ms)`);
    expect(err.mock.calls.map((c) => c[0])).toEqual(["      Error: boom", "      a\n      b"]);
  });

  it("prints a diff under a failed comparison", () => {
    printTestSuiteResult({
      name: "s",
      status: "failed",
      testResult: {
        name: "t",
        status: "failed",
        durationMs: 1,
        error: { message: "Expected 1 to be 2", matcher: "toBe", expected: "2", actual: "1" },
      },
    });
    expect(strip(out(err))).toContain("    Error: Expected 1 to be 2\n    - Expected\n    + Received\n\n    - 2\n    + 1");
  });

  it("prints the message once: the stack's lines that repeat it are left out", () => {
    const message = "Expected {\n  a: 1\n} to equal {\n  a: 2\n}";
    const frames = "    at compare (matchers.ts:201:49)\n    at x.test.ts:7:85";
    for (const header of ["Error", "AssertionError"]) {
      err.mockClear();
      printTestSuiteResult({
        name: "s",
        status: "failed",
        testResult: { name: "t", status: "failed", durationMs: 1, error: { message, stack: `${header}: ${message}\n${frames}` } },
      });
      const printed = strip(out(err));
      expect(printed.split("to equal")).toHaveLength(2);
      expect(printed).toBe(
        "    Error: Expected {\n  a: 1\n} to equal {\n  a: 2\n}\n" + "        at compare (matchers.ts:201:49)\n" + "        at x.test.ts:7:85",
      );
    }
  });

  it("prints the message, then the diff, then the stack's frames", () => {
    printTestSuiteResult({
      name: "s",
      status: "failed",
      testResult: {
        name: "t",
        status: "failed",
        durationMs: 1,
        error: { message: "Expected 1 to be 2", stack: "AssertionError: Expected 1 to be 2\n    at f (a.test.ts:1:1)", expected: "2", actual: "1" },
      },
    });
    expect(strip(out(err))).toBe("    Error: Expected 1 to be 2\n    - Expected\n    + Received\n\n    - 2\n    + 1\n        at f (a.test.ts:1:1)");
  });

  it("keeps a stack that does not start with the message, and prints nothing for one that is only the message", () => {
    printTestSuiteResult({
      name: "s",
      status: "failed",
      testResult: { name: "t", status: "failed", durationMs: 1, error: { message: "boom", stack: "something else\n    at f (a.ts:1:1)" } },
    });
    expect(strip(out(err))).toBe("    Error: boom\n    something else\n        at f (a.ts:1:1)");
    err.mockClear();
    printTestSuiteResult({
      name: "s",
      status: "failed",
      testResult: { name: "t", status: "failed", durationMs: 1, error: { message: "boom", stack: "Error: boom" } },
    });
    expect(strip(out(err))).toBe("    Error: boom");
  });

  it("warns when a non-skipped suite has no results", () => {
    printTestSuiteResult({ name: "empty", status: "passed" });
    expect(strip(out(err))).toContain('No results for test suite "empty".');
  });

  it("does not warn for a skipped suite without results", () => {
    printTestSuiteResult({ name: "skip", status: "skipped" });
    expect(err).not.toHaveBeenCalled();
  });
});

describe("printSummary", () => {
  const base: RunSummary = {
    total: 3,
    passed: 3,
    failed: 0,
    skipped: 0,
    durationMs: 250,
    testSuitesResults: [{ name: "a", status: "passed" }],
  };

  it("reports a passing run", () => {
    printSummary(base);
    const text = strip(out(log));
    expect(text).toContain("Suites:   1 passed, 1 total");
    expect(text).toContain("Tests:    3 passed, 3 total");
    expect(text).toContain("Duration: 250ms");
    expect(text).toContain("PASS");
    expect(text).toContain("All tests passed");
  });

  it("reports failures with error messages and seconds formatting", () => {
    printSummary({
      total: 2,
      passed: 1,
      failed: 1,
      skipped: 0,
      durationMs: 1500,
      testSuitesResults: [
        { name: "a", status: "passed" },
        { name: "b", status: "failed", testResult: { name: "b", status: "failed", durationMs: 1, error: { message: "l1\nl2" } } },
      ],
    });
    const text = strip(out(log));
    expect(text).toContain("Suites:   1 passed, 1 failed, 2 total");
    expect(text).toContain("Duration: 1.50s");
    expect(text).toContain("      l1");
    expect(text).toContain("      l2");
    expect(text).toContain("FAIL");
    expect(text).toContain("1 test(s) failed");
  });

  it("reports skipped suites and tests in the summary counts", () => {
    printSummary({
      total: 3,
      passed: 2,
      failed: 0,
      skipped: 1,
      durationMs: 10,
      testSuitesResults: [
        { name: "a", status: "passed" },
        { name: "b", status: "skipped" },
      ],
    });
    const text = strip(out(log));
    expect(text).toContain("Suites:   1 passed, 1 skipped, 2 total");
    expect(text).toContain("Tests:    2 passed, 1 skipped, 3 total");
  });

  it("reports an aborted run with its reason and the tests that never ran", () => {
    printSummary({
      total: 4,
      passed: 1,
      failed: 3,
      skipped: 0,
      durationMs: 10,
      testSuitesResults: [{ name: "a", status: "failed" }],
      incomplete: 2,
      aborted: { reason: "crashed", message: "the target detached (process-terminated)" },
    });
    const text = strip(out(log));
    expect(text).toContain("Run aborted (crashed): the target detached (process-terminated)");
    expect(text).toContain("Tests:    1 passed, 3 failed (2 not run), 4 total");
  });

  it("prints nothing about an abort for a run that was not aborted", () => {
    printSummary(base);
    expect(strip(out(log))).not.toContain("aborted");
  });
});

describe("writeRunSummaryJson", () => {
  it("writes pretty JSON to the given path", async () => {
    const dir = await mkdtemp(join(tmpdir(), "report-"));
    try {
      const file = join(dir, "r.json");
      const summary: RunSummary = { total: 1, passed: 1, failed: 0, skipped: 0, durationMs: 1, testSuitesResults: [] };
      await writeRunSummaryJson(summary, file);
      const text = await readFile(file, "utf-8");
      expect(JSON.parse(text)).toEqual(summary);
      expect(text).toContain("\n  ");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
