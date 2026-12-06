import { describe, expect, it } from "@jest/globals";
import { createMatcher } from "../../src/agent-runtime/matchers.js";

// The matchers are plain TypeScript; their messages must stay readable for large values: a failed assertion on a list
// of 1,258 export names once printed all of them, a 16 KB line. Values in messages are cut as the diff's are.
const messageOf = (assertion: () => void): string => {
  try {
    assertion();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected the assertion to fail");
};

const names = Array.from({ length: 1258 }, (_, i) => `export_${i}`);

describe("matcher messages", () => {
  it("cut a large array in toHaveLength after its first items", () => {
    const message = messageOf(() => createMatcher(names).toHaveLength(3));
    expect(message).toMatch(/^Expected \[\n {2}"export_0",\n/);
    expect(message).toContain('  "export_99",\n  … 1158 more,\n] to have length 3 but got 1258');
    expect(message).not.toContain("export_100");
    expect(message.length).toBeLessThan(2000);
  });

  it("cut large values in the other matchers that print them", () => {
    const set = new Set(names);
    const record = Object.fromEntries(names.map((name) => [name, 1]));
    const assertions: [string, () => void][] = [
      ["toBe", () => createMatcher(names).toBe([])],
      ["toBeFalsy", () => createMatcher(names).toBeFalsy()],
      ["toBeNull", () => createMatcher(names).toBeNull()],
      ["toEqual", () => createMatcher(names).toEqual([])],
      ["toMatchObject", () => createMatcher(record).toMatchObject({ missing: 1 })],
      ["toContain", () => createMatcher(names).toContain("missing")],
      ["toContain (Set)", () => createMatcher(set).toContain("missing")],
      ["toContainEqual", () => createMatcher(names).toContainEqual("missing")],
      ["toBeInstanceOf", () => createMatcher(names).toBeInstanceOf(Map)],
      ["toHaveProperty", () => createMatcher(record).toHaveProperty("missing")],
      ["toHaveProperty with a value", () => createMatcher({ list: names }).toHaveProperty("list", [])],
      ["not.toHaveLength", () => createMatcher(names, true).toHaveLength(1258)],
    ];
    for (const [matcher, assertion] of assertions) {
      const message = messageOf(assertion);
      expect({ matcher, cut: message.includes("… 1158 more") }).toEqual({ matcher, cut: true });
      expect({ matcher, length: message.length < 4000 }).toEqual({ matcher, length: true });
    }
  });

  it("leave out the undefined properties that deepEqual ignores, as JSON.stringify did, but not in toMatchObject", () => {
    const value = { type: "int", value: 42, name: undefined };
    expect(messageOf(() => createMatcher<object>(value).toEqual({ type: "int", value: 43 }))).toBe(
      'Expected {\n  type: "int",\n  value: 42,\n} to equal {\n  type: "int",\n  value: 43,\n}',
    );
    expect(messageOf(() => createMatcher<object[]>([value]).toContainEqual({ value: 1 }))).not.toContain("name: undefined");
    expect(messageOf(() => createMatcher({ a: value }).toHaveProperty("a", {}))).not.toContain("name: undefined");
    // toMatchObject requires an expected property to exist, so an undefined one is part of what it checks
    expect(messageOf(() => createMatcher<object>({}).toMatchObject({ name: undefined }))).toContain("name: undefined");
  });

  it("print primitives as before", () => {
    expect(messageOf(() => createMatcher(1).toBe(2))).toBe("Expected 1 to be 2");
    expect(messageOf(() => createMatcher<unknown>("a").toBeNull())).toBe("Expected a to be null");
    expect(messageOf(() => createMatcher("abc").toHaveLength(2))).toBe('Expected "abc" to have length 2 but got 3');
    expect(messageOf(() => createMatcher(["a"]).toContain("b"))).toBe('Expected [\n  "a",\n] to contain "b"');
  });
});
