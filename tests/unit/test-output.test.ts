import { describe, expect, it } from "@jest/globals";
import type { TestResult, TestSuiteResult } from "../../src/host/protocol.js";
import { MAX_OUTPUT_ENTRIES_PER_TEST, resolveLocations, resolveSourceFile, resolveStack, TestOutputCollector } from "../../src/host/test-output.js";

describe("resolveSourceFile", () => {
  it("makes a source-map path relative to the current directory", () => {
    expect(resolveSourceFile("../../../tests/a.test.ts", "/p", "/p")).toBe("tests/a.test.ts");
    expect(resolveSourceFile("../../../tests/a.test.ts", "/p", "/p/tests")).toBe("a.test.ts");
    expect(resolveSourceFile("./tests/a.test.ts", "/p", "/elsewhere")).toBe("../p/tests/a.test.ts");
    expect(resolveSourceFile("..\\..\\tests\\a.test.ts", "/p", "/p")).toBe("tests/a.test.ts");
  });

  it("resolves every location in a result tree", () => {
    const tree: TestResult = {
      name: "s",
      status: "passed",
      durationMs: 0,
      location: { file: "../../x.test.ts", line: 1, column: 1 },
      children: [{ name: "t", status: "passed", durationMs: 0, location: { file: "../../x.test.ts", line: 2, column: 3 } }],
    };
    resolveLocations(tree, "/p", "/p");
    expect(tree.location?.file).toBe("x.test.ts");
    expect(tree.children?.[0].location).toEqual({ file: "x.test.ts", line: 2, column: 3 });
  });
});

describe("resolveStack", () => {
  it("makes the source-map paths of QuickJS and V8 frames relative to the current directory", () => {
    const qjs = [
      "Error: Expected 1 to be 2",
      "    at AssertionError (matchers.ts:51:5)",
      "    at compare (../../../.frida-test-cache/OfQOr1/matchers.ts:201:53)",
      "    at <anonymous> (../../src/shared/utils.test.ts:79:39)",
    ].join("\n");
    expect(resolveStack(qjs, "/p", "/p")).toBe(
      [
        "Error: Expected 1 to be 2",
        "    at AssertionError (matchers.ts:51:5)",
        "    at compare (.frida-test-cache/OfQOr1/matchers.ts:201:53)",
        "    at <anonymous> (src/shared/utils.test.ts:79:39)",
      ].join("\n"),
    );
    const v8 = "AssertionError: x\n    at Object.toEqual (../../a/m.ts:210:7)\n    at ../../src/u.test.ts:7:85\n    at async run (../../a/r.ts:1:2)";
    expect(resolveStack(v8, "/p", "/p/src")).toBe(
      "AssertionError: x\n    at Object.toEqual (../a/m.ts:210:7)\n    at u.test.ts:7:85\n    at async run (../a/r.ts:1:2)",
    );
  });

  it("leaves the message and frames that can't be mapped unchanged", () => {
    const stack = "Error: see ../../x.ts:1:2 for details\n    at f (matchers.ts:51:5)\n    at native\n    at /abs/a.ts:1:1\n    at g (<anonymous>)";
    expect(resolveStack(stack, "/p", "/p")).toBe(stack);
  });

  it("is applied to the errors in a result tree by resolveLocations", () => {
    const tree: TestResult = {
      name: "s",
      status: "failed",
      durationMs: 0,
      children: [{ name: "t", status: "failed", durationMs: 0, error: { message: "m", stack: "Error: m\n    at ../../x.test.ts:2:3" } }],
    };
    resolveLocations(tree, "/p", "/p");
    expect(tree.children?.[0].error).toEqual({ message: "m", stack: "Error: m\n    at x.test.ts:2:3" });
  });
});

describe("TestOutputCollector", () => {
  const leaf = (name: string): TestResult => ({ name, status: "passed", durationMs: 0 });

  it("collects a test's output, hooks included, and attaches it to its result", () => {
    const output = new TestOutputCollector();
    output.record("beforeEach", ["s", "t"], { level: "info", text: "a" });
    output.record("test", ["s", "t"], { level: "warning", text: "b" });
    output.record("beforeAll", ["s"], { level: "info", text: "not a test's" });
    const [t, u] = [leaf("t"), leaf("u")];
    output.finish(["s", "t"], t);
    output.finish(["s", "u"], u);
    expect(t.output).toEqual([
      { level: "info", text: "a" },
      { level: "warning", text: "b" },
    ]);
    expect(u).not.toHaveProperty("output");

    const tree: TestResult = { name: "s", status: "passed", durationMs: 0, children: [leaf("t"), leaf("u")] };
    output.cursor().attach(tree);
    expect(tree.children?.[0].output).toHaveLength(2);
    expect(tree.children?.[1]).not.toHaveProperty("output");
  });

  it("gives tests with the same path their own output, in run order, on every walk", () => {
    const output = new TestOutputCollector();
    for (const text of ["first", "second"]) {
      output.record("test", ["s", "t"], { level: "info", text });
      output.finish(["s", "t"]);
    }
    for (let walk = 0; walk < 2; walk++) {
      const tree: TestResult = { name: "s", status: "passed", durationMs: 0, children: [leaf("t"), leaf("t")] };
      output.cursor().attach(tree);
      expect(tree.children?.map((child) => child.output?.[0].text)).toEqual(["first", "second"]);
    }
  });

  it("keeps a bounded number of lines per test", () => {
    const output = new TestOutputCollector();
    for (let i = 0; i < MAX_OUTPUT_ENTRIES_PER_TEST + 5; i++) output.record("test", ["t"], { level: "info", text: String(i) });
    const result = leaf("t");
    output.finish(["t"], result);
    const entries = result.output;
    expect(entries).toHaveLength(MAX_OUTPUT_ENTRIES_PER_TEST + 1);
    expect(entries?.at(-1)).toEqual({ level: "info", text: "… 5 more line(s) not kept" });
  });

  it("finishes the tests still running when a run is cut short", () => {
    const output = new TestOutputCollector();
    output.record("test", ["s", "t"], { level: "info", text: "last words" });
    output.finishAll();
    const crashed = leaf("t");
    output.cursor().attach({ name: "s", status: "failed", durationMs: 0, children: [crashed] });
    expect(crashed.output).toEqual([{ level: "info", text: "last words" }]);
  });

  describe("with errors of callbacks", () => {
    const at = (line: number) => ({ file: "a.test.ts", line, column: 1 });
    const boom = (message = "boom") => ({ message });
    const group = (name: string, children: TestResult[], line?: number): TestResult => ({
      name,
      status: "passed",
      durationMs: 0,
      children,
      ...(line !== undefined && { location: at(line) }),
    });
    const suiteOf = (testResult: TestResult): TestSuiteResult => ({ name: testResult.name, status: testResult.status, testResult });

    it("fails the test whose step was running, and everything above it", () => {
      const output = new TestOutputCollector();
      output.recordError({ step: "afterEach", path: ["s", "d", "t"] }, boom());
      const finished = leaf("t");
      output.finish(["s", "d", "t"], finished);
      expect(finished).toMatchObject({ status: "failed", error: boom() });

      const suite = suiteOf(group("s", [group("d", [leaf("t")]), leaf("u")]));
      const cursor = output.cursor();
      cursor.attachSuite(suite);
      expect(suite).toMatchObject({
        status: "failed",
        testResult: { status: "failed", children: [{ status: "failed", children: [finished] }, { status: "passed" }] },
      });
      expect(cursor.unattachedErrors()).toEqual([]);
    });

    it("gives it to the one of two tests with the same path that ran", () => {
      const output = new TestOutputCollector();
      output.recordError({ step: "test", path: ["s", "t"] }, boom());
      output.finish(["s", "t"]);
      const notRun: TestResult = { ...leaf("t"), status: "failed", error: { message: 'parent suite "s" failed before this test could run' } };
      const suite = suiteOf(group("s", [{ ...leaf("t"), status: "skipped" }, notRun, leaf("t")]));
      output.cursor().attachSuite(suite);
      expect(suite.testResult?.children?.map(({ status, error }) => [status, error?.message])).toEqual([
        ["skipped", undefined],
        ["failed", notRun.error?.message],
        ["failed", "boom"],
      ]);
    });

    it("adds a failed hook to the describe() whose hook was running", () => {
      const output = new TestOutputCollector();
      for (const step of ["beforeAll", "afterAll"] as const) {
        output.startStep({ step, path: ["s", "d"] });
        output.recordError({ step, path: ["s", "d"] }, boom(step));
      }
      const suite = suiteOf(group("s", [group("d", [leaf("t")])]));
      output.cursor().attachSuite(suite);
      expect(suite.status).toBe("failed");
      expect(suite.testResult?.children?.[0].children?.map(({ name, status }) => [name, status])).toEqual([
        ["beforeAll hook", "failed"],
        ["t", "passed"],
        ["afterAll hook", "failed"],
      ]);
    });

    it("adds it to a hook that failed on its own", () => {
      const output = new TestOutputCollector();
      output.startStep({ step: "afterAll", path: ["s"] });
      output.recordError({ step: "afterAll", path: ["s"] }, boom());
      const suite = suiteOf(group("s", [{ name: "afterAll hook", status: "failed", durationMs: 0, error: { message: "own" } }]));
      output.cursor().attachSuite(suite);
      expect(suite.testResult?.children).toMatchObject([{ name: "afterAll hook", error: { message: "own", stack: "own\n\nboom" } }]);
    });

    it("tells describes with the same path apart, by their place in the file and then by their order", () => {
      const output = new TestOutputCollector();
      const run = (line: number, fails: boolean) => {
        const hook = { path: ["s", "d"], location: at(line) };
        output.startStep({ ...hook, step: "beforeAll" });
        output.startStep({ step: "test", path: ["s", "d", "t"] });
        output.startStep({ ...hook, step: "afterAll" });
        if (fails) output.recordError({ ...hook, step: "afterAll" }, boom());
      };
      run(5, false);
      run(5, true);
      run(9, true);
      const suite = suiteOf(group("s", [group("d", [], 9), group("d", [], 1), group("d", [], 5), group("d", [], 5)]));
      const cursor = output.cursor();
      cursor.attachSuite(suite);
      expect(suite.testResult?.children?.map(({ status }) => status)).toEqual(["failed", "passed", "passed", "failed"]);
      expect(cursor.unattachedErrors()).toEqual([]);
    });

    it("makes suites of what belongs to no result: top-level hooks, no step at all, and tests that are missing", () => {
      const output = new TestOutputCollector();
      output.startStep({ step: "beforeAll", path: [] });
      output.recordError({ step: "beforeAll", path: [] }, boom("root"));
      output.recordError(undefined, boom("late"));
      output.recordError(undefined, boom("later"));
      output.recordError({ step: "test", path: ["s", "t"] }, boom("lost"));
      output.finishAll();
      const suites = output.cursor().unattachedErrors();
      expect(suites.map(({ name, status, testResult }) => [name, status, testResult?.error?.message])).toEqual([
        ["beforeAll hook", "failed", "root"],
        ["(outside of a test)", "failed", "late"],
        ["s \u203a t", "failed", "lost"],
      ]);
      expect(suites[1].testResult?.error?.stack).toBe("late\n\nlater");
    });

    it("adds the error of a hook of a file to the suite that names this file, not to the one of another file", () => {
      const collector = new TestOutputCollector();
      for (const file of ["tests/a.test.ts", "tests/b.test.ts"]) {
        const step = { step: "afterAll" as const, path: [], location: { file, line: 1, column: 1 } };
        collector.startStep(step);
        collector.recordError(step, { message: `boom in ${file}` });
      }
      const cursor = collector.cursor();
      const name = "afterAll hook of tests/b.test.ts";
      const suite = suiteOf({ name, status: "failed", durationMs: 0, error: { message: "own" } });
      cursor.attachSuite(suite);
      expect(suite.testResult?.error?.stack).toContain("boom in tests/b.test.ts");
      expect(cursor.unattachedErrors().map(({ testResult }) => testResult?.error?.message)).toEqual(["boom in tests/a.test.ts"]);
    });

    it("adds the error of a top-level hook to the suite that stands for the hook", () => {
      const output = new TestOutputCollector();
      output.startStep({ step: "afterAll", path: [] });
      output.recordError({ step: "afterAll", path: [] }, boom());
      const suite = suiteOf({ name: "afterAll hook", status: "failed", durationMs: 0, error: { message: "own" } });
      const cursor = output.cursor();
      cursor.attachSuite(suite);
      expect(suite.testResult?.error?.stack).toBe("own\n\nboom");
      expect(cursor.unattachedErrors()).toEqual([]);
    });
  });
});
