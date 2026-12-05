import { describe, expect, it } from "@jest/globals";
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

  it("prints both values in full instead of diffing very long ones", () => {
    const long = Array.from({ length: 2001 }, (_, i) => String(i)).join("\n");
    const lines = strip(formatErrorDiff({ message: "m", expected: long, actual: "x" }));
    expect(lines.slice(0, 4)).toEqual(["- Expected", "+ Received", "", "- 0"]);
    expect(lines.at(-1)).toBe("+ x");
  });
});
