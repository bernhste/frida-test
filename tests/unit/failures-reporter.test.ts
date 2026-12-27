import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { RunSummary, TestSuiteResult } from "../../src/host/protocol.js";
import { formatTestSuiteResult, STATUS_SYMBOLS } from "../../src/host/reporter/console.js";
import { printSuiteFailures } from "../../src/host/reporter/failures.js";
import { printSummary } from "../../src/host/reporter/summary.js";
import { failedFileSummary } from "../../src/host/run-summary.js";

let log: jest.SpiedFunction<typeof console.log>;
let err: jest.SpiedFunction<typeof console.log>;
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const out = (spy: typeof log) =>
  spy.mock.calls
    .map((c) => c.join(" "))
    .join("\n")
    .replace(ANSI, "");
const FAILED = STATUS_SYMBOLS.failed;

beforeEach(() => {
  log = jest.spyOn(console, "log").mockImplementation(() => {});
  err = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe("the failures reporter", () => {
  it("prints only the summary for a run that passes", () => {
    const suites: TestSuiteResult[] = [
      {
        name: "a",
        status: "passed",
        testResult: {
          name: "a",
          status: "passed",
          durationMs: 3,
          children: [
            { name: "ok", status: "passed", durationMs: 1, output: [{ level: "info", text: "noise" }] },
            { name: "later", status: "skipped", durationMs: 0 },
          ],
        },
      },
      { name: "b", status: "skipped" },
    ];
    for (const suite of suites) printSuiteFailures(suite);
    expect(log).not.toHaveBeenCalled();

    printSummary({ total: 2, passed: 1, failed: 0, skipped: 1, durationMs: 264, testSuitesResults: suites }, { failuresOnly: true });
    expect(out(log)).toBe(
      [
        "Summary",
        "  Suites:   1 passed, 1 skipped, 2 total",
        "  Tests:    1 passed, 1 skipped, 2 total",
        "  Duration: 264ms",
        "",
        " PASS  All tests passed",
        "",
      ].join("\n"),
    );
    expect(err).not.toHaveBeenCalled();
  });

  it("prints a failed test under its full name, with its error as pretty prints it and what it logged", () => {
    const error = {
      message: "Expected 1 to be 2",
      stack: "AssertionError: Expected 1 to be 2\n    at f (a.test.ts:7:3)",
      matcher: "toBe",
      expected: "2",
      actual: "1",
    };
    const suite: TestSuiteResult = {
      name: "Hooks",
      status: "failed",
      testResult: {
        name: "Hooks",
        status: "failed",
        durationMs: 9,
        children: [
          { name: "passes", status: "passed", durationMs: 1, output: [{ level: "info", text: "from a test that passed" }] },
          {
            name: "SSL",
            status: "failed",
            durationMs: 4,
            children: [
              {
                name: "pins",
                status: "failed",
                durationMs: 2,
                error,
                output: [
                  { level: "info", text: "before each" },
                  { level: "warning", text: "two\nlines" },
                ],
              },
            ],
          },
        ],
      },
    };
    printSuiteFailures(suite);

    const printed = out(log);
    expect(printed).toBe(
      [
        `${FAILED} Hooks \u203a SSL \u203a pins (2ms)`,
        "  Error: Expected 1 to be 2",
        "  - Expected",
        "  + Received",
        "",
        "  - 2",
        "  + 1",
        "      at f (a.test.ts:7:3)",
        "  Output:",
        "    before each",
        "    [warning] two",
        "    lines",
        "",
      ].join("\n"),
    );
    const prettyError = formatTestSuiteResult({ name: "s", status: "failed", testResult: { name: "t", status: "failed", durationMs: 2, error } })
      .replace(ANSI, "")
      .split("\n")
      .slice(2)
      .map((line) => line.replace(/^ {2}/, ""));
    expect(printed.split("\n").slice(1, 8)).toEqual(prettyError);
  });

  it("prints each failed test of a suite as a block of its own", () => {
    const failing = (name: string) => ({ name, status: "failed" as const, durationMs: 1, error: { message: `${name} broke` } });
    printSuiteFailures({
      name: "s",
      status: "failed",
      testResult: { name: "s", status: "failed", durationMs: 3, children: [failing("first"), failing("second")] },
    });
    expect(out(log)).toBe(
      [`${FAILED} s \u203a first (1ms)`, "  Error: first broke", "", `${FAILED} s \u203a second (1ms)`, "  Error: second broke", ""].join("\n"),
    );
  });

  it("prints a describe whose beforeAll hook threw once, for all of its tests", () => {
    const notRun = (name: string) => ({
      name,
      status: "failed" as const,
      durationMs: 0,
      error: { message: 'parent suite "db" failed before this test could run' },
    });
    printSuiteFailures({
      name: "s",
      status: "failed",
      testResult: {
        name: "s",
        status: "failed",
        durationMs: 5,
        children: [
          {
            name: "db",
            status: "failed",
            durationMs: 4,
            error: { message: "no connection", stack: "Error: no connection\n    at beforeAll (db.test.ts:3:9)" },
            children: [notRun("reads"), { name: "writes", status: "failed", durationMs: 0, children: [notRun("one"), notRun("two")] }],
          },
        ],
      },
    });
    expect(out(log)).toBe(
      [`${FAILED} s \u203a db (4ms)`, "  Error: no connection", "      at beforeAll (db.test.ts:3:9)", "  3 test(s) of it failed with it", ""].join(
        "\n",
      ),
    );
  });

  it("counts only the tests that failed with their describe, and prints its failed hooks as well", () => {
    const notRun = {
      name: "reads",
      status: "failed" as const,
      durationMs: 0,
      error: { message: 'parent suite "db" failed before this test could run' },
    };
    printSuiteFailures({
      name: "db",
      status: "failed",
      testResult: {
        name: "db",
        status: "failed",
        durationMs: 4,
        error: { message: "no connection" },
        children: [
          notRun,
          { name: "later", status: "skipped", durationMs: 0 },
          { name: "afterAll hook", status: "failed", durationMs: 0, error: { message: "Uncaught in a callback: gone" } },
        ],
      },
    });
    expect(out(log)).toBe(
      [
        `${FAILED} db (4ms)`,
        "  Error: no connection",
        "  1 test(s) of it failed with it",
        "",
        `${FAILED} db \u203a afterAll hook (0ms)`,
        "  Error: Uncaught in a callback: gone",
        "",
      ].join("\n"),
    );
  });

  it("prints a failed afterAll hook and a failed root hook", () => {
    printSuiteFailures({
      name: "s",
      status: "failed",
      testResult: {
        name: "s",
        status: "failed",
        durationMs: 2,
        children: [
          { name: "ok", status: "passed", durationMs: 1 },
          { name: "afterAll hook", status: "failed", durationMs: 0, error: { message: "cleanup broke" } },
        ],
      },
    });
    printSuiteFailures({
      name: "beforeAll hook",
      status: "failed",
      testResult: {
        name: "beforeAll hook",
        status: "failed",
        durationMs: 0,
        failureReason: "crashed",
        error: { message: "the target detached (process-terminated) (while running a beforeAll hook)" },
      },
    });
    expect(out(log)).toBe(
      [
        `${FAILED} s \u203a afterAll hook (0ms)`,
        "  Error: cleanup broke",
        "",
        `${FAILED} beforeAll hook (0ms)`,
        "  Error: the target detached (process-terminated) (while running a beforeAll hook)",
        "",
      ].join("\n"),
    );
  });

  it("prints a suite that doesn't load", () => {
    const [suite] = failedFileSummary("tests/broken.test.ts", new Error("boom at load"), 12).testSuitesResults;
    printSuiteFailures(suite);
    expect(out(log)).toBe([`${FAILED} tests/broken.test.ts (12ms)`, "  Error: boom at load", ""].join("\n"));
  });

  it("prints the tests and suites that an aborted run left out, and why the run was aborted", () => {
    const abort = "the target detached (process-terminated)";
    const suites: TestSuiteResult[] = [
      {
        name: "a",
        status: "failed",
        testResult: {
          name: "a",
          status: "failed",
          durationMs: 0,
          children: [
            { name: "ok", status: "passed", durationMs: 1 },
            {
              name: "kills",
              status: "failed",
              durationMs: 0,
              failureReason: "crashed",
              error: { message: `${abort} (while running the test)` },
              output: [{ level: "info", text: "last words" }],
            },
            { name: "2 test(s) not run", status: "failed", durationMs: 0, failureReason: "incomplete", error: { message: `Not run: ${abort}` } },
          ],
        },
      },
      {
        name: "b",
        status: "failed",
        testResult: { name: "b", status: "failed", durationMs: 0, failureReason: "incomplete", error: { message: `Not run: ${abort}` } },
      },
    ];
    for (const suite of suites) printSuiteFailures(suite);
    const summary: RunSummary = {
      total: 7,
      passed: 1,
      failed: 6,
      skipped: 0,
      durationMs: 1500,
      testSuitesResults: suites,
      incomplete: 5,
      aborted: { reason: "crashed", message: abort },
    };
    printSummary(summary, { failuresOnly: true });
    expect(out(log)).toBe(
      [
        `${FAILED} a \u203a kills (0ms)`,
        `  Error: ${abort} (while running the test)`,
        "  Output:",
        "    last words",
        "",
        `${FAILED} a \u203a 2 test(s) not run (0ms)`,
        `  Error: Not run: ${abort}`,
        "",
        `${FAILED} b (0ms)`,
        `  Error: Not run: ${abort}`,
        "",
        `Run aborted (crashed): ${abort}`,
        "",
        "Summary",
        "  Suites:   2 failed, 2 total",
        "  Tests:    1 passed, 6 failed (5 not run), 7 total",
        "  Duration: 1.50s",
        "",
        " FAIL  6 test(s) failed",
        "",
      ].join("\n"),
    );
  });

  it("does not let a failed suite without a failed test pass silently", () => {
    printSuiteFailures({ name: "odd", status: "failed", testResult: { name: "odd", status: "failed", durationMs: 0, children: [] } });
    printSuiteFailures({ name: "empty", status: "failed" });
    expect(out(log)).toBe([`${FAILED} odd (0ms)`, "", `${FAILED} Test suite "empty" failed`, ""].join("\n"));
    expect(out(err)).toContain('No results for test suite "empty".');
  });

  it("escapes control characters of names and output", () => {
    const esc = String.fromCharCode(27);
    printSuiteFailures({
      name: "s",
      status: "failed",
      testResult: {
        name: `s${esc}[2J`,
        status: "failed",
        durationMs: 0,
        error: { message: "m" },
        output: [{ level: "info", text: `${esc}[1A PASS` }],
      },
    });
    expect(log.mock.calls.flat().join("")).not.toContain(esc);
  });
});
