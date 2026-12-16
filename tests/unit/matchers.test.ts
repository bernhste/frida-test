import { describe, expect, it } from "@jest/globals";
import { AssertionError, createMatcher } from "../../src/agent-runtime/matchers.js";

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
    expect(messageOf(() => createMatcher<object>({}).toMatchObject({ name: undefined }))).toContain("name: undefined");
  });

  it("print primitives as before", () => {
    expect(messageOf(() => createMatcher(1).toBe(2))).toBe("Expected 1 to be 2");
    expect(messageOf(() => createMatcher<unknown>("a").toBeNull())).toBe("Expected a to be null");
    expect(messageOf(() => createMatcher("abc").toHaveLength(2))).toBe('Expected "abc" to have length 2 but got 3');
    expect(messageOf(() => createMatcher(["a"]).toContain("b"))).toBe('Expected [\n  "a",\n] to contain "b"');
  });
});

const errorOf = (assertion: () => void): unknown => {
  try {
    assertion();
  } catch (error) {
    return error;
  }
  throw new Error("expected the assertion to fail");
};

const duplicateKeys = (): object =>
  new Proxy(
    {},
    {
      ownKeys: () => ["a", "a"],
      getOwnPropertyDescriptor: () => ({ value: 1, enumerable: true, configurable: true }),
    },
  );

const revoked = (): object => {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
};

const throwingGetter = (): object => ({
  get bad(): never {
    throw new Error("getter");
  },
});

describe("matchers on values that cannot be formatted", () => {
  it("pass without formatting them", () => {
    for (const value of [duplicateKeys(), revoked(), throwingGetter()]) {
      createMatcher(value, true).toBeNull();
      createMatcher(value).toBeTruthy();
      createMatcher(value).toBeDefined();
      createMatcher(value).toBe(value);
      createMatcher(value, true).toBe({});
    }
  });

  it("fail with an AssertionError that names the matcher, not with the value's own error", () => {
    for (const make of [revoked, throwingGetter, duplicateKeys]) {
      const value = make();
      const toBeNull = errorOf(() => createMatcher(value).toBeNull());
      expect(toBeNull).toBeInstanceOf(AssertionError);
      expect((toBeNull as Error).message).toMatch(/ to be null$/);
      const toEqual = errorOf(() => createMatcher<object>(value).toEqual({}));
      expect(toEqual).toBeInstanceOf(AssertionError);
      expect((toEqual as Error).message).toMatch(/toEqual|to equal/);
    }
  });

  it("send a diff that marks the value instead of failing", () => {
    const error = errorOf(() => createMatcher<object>(duplicateKeys()).toBe({})) as AssertionError;
    expect(error).toBeInstanceOf(AssertionError);
    expect(error.actual).toMatch(/^Object <cannot be formatted: .+>$/);
    expect(error.expected).toBe("{}");
  });

  it("build no message for a passing assertion", () => {
    let reads = 0;
    const counted = new Proxy({}, { ownKeys: () => (reads++, []) });
    createMatcher(counted, true).toBeNull();
    createMatcher(counted).toBe(counted);
    createMatcher(counted).toEqual(counted);
    createMatcher(counted).toBeInstanceOf(Object);
    createMatcher<unknown>(() => {
      throw counted;
    }).toThrow(Object as unknown as ErrorConstructor);
    expect(reads).toBe(0);
  });
});
