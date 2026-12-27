import { describe, expect, it } from "@jest/globals";
import { AssertionError, createMatcher } from "../../src/agent-runtime/matchers.js";
import { fn } from "../../src/agent-runtime/mock.js";
import { createExpectMatcher } from "../../src/agent-runtime/modifiers.js";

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

describe("deep comparison", () => {
  const holds = (assertion: () => void): boolean => {
    try {
      assertion();
      return true;
    } catch (error) {
      expect(error).toBeInstanceOf(AssertionError);
      return false;
    }
  };
  const equals = (a: unknown, b: unknown): boolean => {
    const equal = holds(() => createMatcher(a).toEqual(b));
    expect(holds(() => createMatcher(b).toEqual(a))).toBe(equal);
    expect(holds(() => createMatcher(a, true).toEqual(b))).toBe(!equal);
    return equal;
  };
  const matches = (actual: unknown, expected: object): boolean =>
    holds(() => createMatcher(actual).toMatchObject(expected as Record<string, unknown>));

  it("ignores undefined items at the end of an array, as Jest does, but not undefined arguments of a call", () => {
    expect(equals([1, undefined], [1])).toBe(true);
    expect(equals([, 1], [undefined, 1])).toBe(true);
    expect(equals([1, 2], [1])).toBe(false);
    const mock = fn();
    mock(1);
    for (const matcher of [createMatcher(mock).toHaveBeenCalledWith, createMatcher(mock).toHaveBeenLastCalledWith]) {
      expect(holds(() => matcher(1))).toBe(true);
      expect(holds(() => matcher(1, undefined))).toBe(false);
    }
    expect(holds(() => createMatcher(mock).toHaveBeenNthCalledWith(1, 1))).toBe(true);
    expect(holds(() => createMatcher(mock).toHaveBeenNthCalledWith(1, 1, undefined))).toBe(false);
  });

  it("compares typed arrays completely, in toMatchObject too", () => {
    expect(matches(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2]))).toBe(false);
    expect(matches({ data: new Uint8Array([1]) }, { data: new Uint8Array([]) })).toBe(false);
    expect(matches({ data: new Uint8Array([1]) }, { data: new Uint8Array([1]) })).toBe(true);
    expect(equals(new Uint8Array([1]), new Int8Array([1]))).toBe(false);
    expect(equals(new Float64Array([NaN, 0]), new Float64Array([NaN, 0]))).toBe(true);
    expect(equals(new Float64Array([0]), new Float64Array([-0]))).toBe(false);
    expect(equals(Object.assign(new Uint8Array([1]), { extra: 1 }), new Uint8Array([1]))).toBe(false);
  });

  it("compares boxed primitives and shared memory by value", () => {
    expect(equals(Object(1), Object(1))).toBe(true);
    expect(equals(Object(1), Object(2))).toBe(false);
    expect(equals(Object(1n), Object(2n))).toBe(false);
    expect(matches({ n: Object(1) }, { n: Object(2) })).toBe(false);
    expect(equals(new SharedArrayBuffer(1), new SharedArrayBuffer(1))).toBe(true);
    expect(equals(new SharedArrayBuffer(1), new SharedArrayBuffer(2))).toBe(false);
  });

  it("takes objects without keys as equal, as Jest does, unless they are of a class of Frida", () => {
    class Empty {}
    class Items extends Array {}
    const iterator = (): object => [][Symbol.iterator]();
    const promise = (): object => Promise.resolve(1);
    for (const make of [() => ({}), () => Object.create(null), () => new Empty(), () => new Items(), () => new Uint8Array(0), iterator, promise]) {
      expect(equals(make(), make())).toBe(true);
    }
    expect(matches({ a: 1 }, new Empty())).toBe(true);
  });

  it("compares symbol keys, and own keys named like inherited ones", () => {
    const key = Symbol("key");
    expect(equals({ [key]: 1 }, { [key]: 2 })).toBe(false);
    expect(equals({ [key]: 1 }, {})).toBe(false);
    expect(equals({ [key]: undefined }, {})).toBe(true);
    expect(matches({}, { [key]: 1 })).toBe(false);
    class Named {
      _name = "x";
      get name(): string {
        return this._name;
      }
    }
    expect(equals({ name: "x" }, new Named())).toBe(false);
    expect(equals({ toString: Object.prototype.toString }, { a: Object.prototype.toString })).toBe(false);
  });

  it("finds equal but not identical keys of a Map, each only once", () => {
    expect(equals(new Map([[{ id: 1 }, "a"]]), new Map([[{ id: 1 }, "a"]]))).toBe(true);
    expect(equals(new Map([[{ id: 1 }, "a"]]), new Map([[{ id: 1 }, "b"]]))).toBe(false);
    expect(equals(new Map([[{ id: 1 }, "a"]]), new Map([[{ id: 2 }, "a"]]))).toBe(false);
    const twice = new Map([{ id: 1 }, { id: 1 }].map((id) => [id, "a"]));
    const once = new Map([{ id: 1 }, { id: 2 }].map((id) => [id, "a"]));
    expect(equals(twice, once)).toBe(false);
  });

  it("finds the getters of a class in toMatchObject", () => {
    class Point {
      get x(): number {
        return 1;
      }
    }
    expect(matches(new Point(), { x: 1 })).toBe(true);
    expect(matches(new Point(), { x: 2 })).toBe(false);
    expect(matches(new Point(), { y: undefined })).toBe(false);
  });

  it("compares circular and shared values, and nothing that rests on a comparison that failed", () => {
    const ring = (id: number): { inner: object } => {
      const inner: Record<string, unknown> = {};
      const node = { inner, value: { id } };
      inner.back = node;
      return node;
    };
    expect(equals(ring(1), ring(1))).toBe(true);
    expect(equals(ring(1), ring(2))).toBe(false);
    // The Set compares first with second, whose inner objects are only equal if first and second are.
    const [first, second] = [ring(1), ring(2)];
    expect(equals([new Set([first, ring(2)]), first.inner], [new Set([second, ring(1)]), second.inner])).toBe(false);
  });

  it("compares an object shared by many properties once", () => {
    let reads = 0;
    const shared = (): object => {
      let value: object = {
        get leaf(): number {
          reads++;
          return 1;
        },
      };
      for (let i = 0; i < 20; i++) value = { left: value, right: value };
      return value;
    };
    expect(equals(shared(), shared())).toBe(true);
    expect(reads).toBeLessThan(100);
  });
});

describe("other matchers", () => {
  it("gives the same answer every time for toThrow with a global or sticky RegExp", () => {
    const thrower = (): never => {
      throw new Error("boom");
    };
    for (const pattern of [/boom/g, /boom/y]) {
      for (let i = 0; i < 3; i++) {
        createMatcher(thrower).toThrow(pattern);
        expect(() => createMatcher(thrower, true).toThrow(pattern)).toThrow(AssertionError);
      }
      expect(pattern.lastIndex).toBe(0);
    }
  });

  it("takes equal infinities as close", () => {
    createMatcher(Infinity).toBeCloseTo(Infinity);
    createMatcher(Infinity, true).toBeCloseTo(-Infinity);
    createMatcher(Infinity, true).toBeCloseTo(1);
  });

  it("finds the length of a string and a key with leading zeros in toHaveProperty", () => {
    createMatcher("abc").toHaveProperty("length", 3);
    createMatcher({ a: "abc" }).toHaveProperty("a.length", 3);
    createMatcher("abc", true).toHaveProperty("missing");
    expect(() => createMatcher("abc", true).toHaveProperty("length")).toThrow(AssertionError);
    createMatcher({ a: { "007": 1 } }).toHaveProperty("a.007", 1);
    createMatcher({ a: [5, 6] }).toHaveProperty("a.1", 6);
  });
});

describe("resolves and rejects without a matcher", () => {
  const promise = Promise.resolve(1);
  const never = new Promise(() => {});

  it("fail at once and say that a matcher is missing", async () => {
    await expect((async () => await createExpectMatcher(promise).resolves)()).rejects.toThrow(/Expected a matcher after \.resolves/);
    await expect((async () => await createExpectMatcher(never).rejects.not)()).rejects.toThrow(/Expected a matcher after \.rejects/);
    const chained = (createExpectMatcher(promise).resolves as unknown as PromiseLike<unknown>).then(() => "passed");
    await expect(chained).rejects.toThrow(/Expected a matcher/);
  });
});
