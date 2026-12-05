import { describe, expect, it } from "@jest/globals";
import type { TestResult } from "../../src/host/protocol.js";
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
    expect(output.finish(["s", "t"])).toEqual([
      { level: "info", text: "a" },
      { level: "warning", text: "b" },
    ]);
    expect(output.finish(["s", "u"])).toBeUndefined();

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
    const entries = output.finish(["t"]);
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
});
