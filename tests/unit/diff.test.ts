import { describe, expect, it } from "@jest/globals";
import { formatValue } from "../../src/agent-runtime/format.js";
import { diffLines, formatErrorDiff } from "../../src/host/reporter/diff.js";

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const strip = (lines: string[]) => lines.map((line) => line.replace(ANSI, ""));

describe("diffLines", () => {
  it("keeps common lines and marks the rest as expected or actual", () => {
    expect(diffLines("{\n  a: 1,\n  b: 2,\n}", "{\n  a: 1,\n  b: 3,\n}")).toEqual([
      { kind: "same", text: "{" },
      { kind: "same", text: "  a: 1," },
      { kind: "expected", text: "  b: 2," },
      { kind: "actual", text: "  b: 3," },
      { kind: "same", text: "}" },
    ]);
  });

  it("handles lines only on one side", () => {
    expect(diffLines("a\nb", "a")).toEqual([
      { kind: "same", text: "a" },
      { kind: "expected", text: "b" },
    ]);
    expect(diffLines("a", "x\na")).toEqual([
      { kind: "actual", text: "x" },
      { kind: "same", text: "a" },
    ]);
  });
});

describe("formatErrorDiff", () => {
  it("is empty for an error without values to compare", () => {
    expect(formatErrorDiff({ message: "boom" })).toEqual([]);
    expect(formatErrorDiff({ message: "boom", expected: "1" })).toEqual([]);
  });

  it("prints a Jest-style diff of expected and received", () => {
    expect(strip(formatErrorDiff({ message: "m", expected: "[\n  1,\n]", actual: "[\n  2,\n]" }))).toEqual([
      "- Expected",
      "+ Received",
      "",
      "  [",
      "-   1,",
      "+   2,",
      "  ]",
    ]);
  });

  it("explains values that look the same but are not the same object", () => {
    expect(strip(formatErrorDiff({ message: "m", expected: "{\n  a: 1,\n}", actual: "{\n  a: 1,\n}" }))).toEqual([
      "Received: { … (equal in structure, but not the same object)",
    ]);
  });

  it("doesn't call values equal that a deep comparison found different", () => {
    const text = "[\n  1,\n  … 50 more,\n]";
    expect(strip(formatErrorDiff({ message: "m", matcher: "toBe", expected: text, actual: text }))[0]).toMatch(/not the same object/);
    expect(strip(formatErrorDiff({ message: "m", matcher: "toEqual", expected: text, actual: text }))).toEqual([
      "Received: [ … (the difference is in a part that is not printed, e.g. after the first 100 items)",
    ]);
  });

  it("prints both values in full instead of diffing very long ones", () => {
    const long = Array.from({ length: 2001 }, (_, i) => String(i)).join("\n");
    const lines = strip(formatErrorDiff({ message: "m", expected: long, actual: "x" }));
    expect(lines.slice(0, 4)).toEqual(["- Expected", "+ Received", "", "- 0"]);
    expect(lines.at(-1)).toBe("+ x");
  });
});

describe("formatErrorDiff of values formatted by the agent", () => {
  const diffOf = (expected: unknown, actual: unknown, options?: { omitUndefinedProperties?: boolean }) =>
    strip(formatErrorDiff({ message: "m", expected: formatValue(expected, options), actual: formatValue(actual, options) }));

  it("shows only real differences when undefined properties are left out, as toEqual ignores them", () => {
    expect(diffOf({ type: "int", value: 43 }, { type: "int", value: 42, name: undefined }, { omitUndefinedProperties: true })).toEqual([
      "- Expected",
      "+ Received",
      "",
      "  {",
      '    type: "int",',
      "-   value: 43,",
      "+   value: 42,",
      "  }",
    ]);
  });

  it("leaves out undefined properties at any depth, in objects inside arrays too", () => {
    expect(formatValue({ a: { b: undefined, c: 1 }, list: [{ d: undefined }] }, { omitUndefinedProperties: true })).toBe(
      "{\n  a: {\n    c: 1,\n  },\n  list: [\n    {},\n  ],\n}",
    );
  });

  it("keeps undefined where it is the value compared: the top-level value, array items, Map values", () => {
    const options = { omitUndefinedProperties: true };
    expect(formatValue(undefined, options)).toBe("undefined");
    expect(formatValue([undefined, 1], options)).toBe("[\n  undefined,\n  1,\n]");
    expect(formatValue(new Map([["k", undefined]]), options)).toBe('Map {\n  "k" => undefined,\n}');
  });

  it("keeps undefined properties by default, for matchers that do not ignore them", () => {
    expect(diffOf({ a: 1, b: undefined }, { a: 1 })).toEqual(["- Expected", "+ Received", "", "  {", "    a: 1,", "-   b: undefined,", "  }"]);
  });
});
