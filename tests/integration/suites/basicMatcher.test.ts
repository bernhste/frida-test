/// <reference types="../../../src/agent-runtime/globals.d.ts" />
describe("Basic Matcher", () => {
  describe("toBe", () => {
    it("should pass when values are strictly equal", () => {
      expect(1).toBe(1);
      expect("hello").toBe("hello");
    });
    it("should fail when values are not strictly equal", () => {
      expect(() => {
        expect(1).toBe(2);
      }).toThrow();
      expect(() => {
        expect({ a: 1 }).toBe({ a: 1 });
      }).toThrow();
    });
  });

  describe("toEqual", () => {
    it("should pass when values are deeply equal", () => {
      expect({ a: 1 }).toEqual({ a: 1 });
      expect([1, 2, 3]).toEqual([1, 2, 3]);
    });
    it("should fail when values are not deeply equal", () => {
      expect(() => {
        expect({ a: 1 }).toEqual({ a: 2 });
      }).toThrow();
      expect(() => {
        expect([1, 2]).toEqual([1, 2, 3]);
      }).toThrow();
    });
    it("should treat NaN as equal within nested structures", () => {
      expect({ value: NaN }).toEqual({ value: NaN });
    });
    it("should compare Date instances by their time value", () => {
      expect(new Date("2020-01-01T00:00:00Z")).toEqual(new Date("2020-01-01T00:00:00Z"));
      expect(() => {
        expect(new Date("2020-01-01T00:00:00Z")).toEqual(new Date("2021-01-01T00:00:00Z"));
      }).toThrow();
    });
    it("should compare RegExp instances by source and flags", () => {
      expect(/abc/gi).toEqual(/abc/gi);
      expect(() => {
        expect(/abc/g).toEqual(/abc/i);
      }).toThrow();
    });
    it("should compare Map instances by entries", () => {
      expect(
        new Map([
          ["a", 1],
          ["b", 2],
        ]),
      ).toEqual(
        new Map([
          ["a", 1],
          ["b", 2],
        ]),
      );
      expect(() => {
        expect(new Map([["a", 1]])).toEqual(new Map([["a", 2]]));
      }).toThrow();
    });
    it("should compare Set instances by membership regardless of order", () => {
      expect(new Set([1, 2, 3])).toEqual(new Set([3, 2, 1]));
      expect(() => {
        expect(new Set([1, 2])).toEqual(new Set([1, 2, 3]));
      }).toThrow();
    });
    it("should not let one element in the expected Set satisfy two different elements in the actual Set", () => {
      // Regression test: a naive "every element of A has some match in B" comparison can let a
      // single element of B be reused to satisfy two distinct (but deep-equal-shaped) elements of
      // A, wrongly reporting two structurally different Sets as equal.
      expect(() => {
        expect(new Set([{ x: 1 }, { x: 1 }])).toEqual(new Set([{ x: 1 }, { x: 2 }]));
      }).toThrow();
    });
    it("should still pass when a Set genuinely has repeated deep-equal-shaped elements", () => {
      expect(new Set([{ x: 1 }, { x: 1 }])).toEqual(new Set([{ x: 1 }, { x: 1 }]));
    });
  });

  describe("toBeTruthy", () => {
    it("should pass for truthy values", () => {
      expect(true).toBeTruthy();
      expect(1).toBeTruthy();
      expect("non-empty").toBeTruthy();
    });
    it("should fail for falsy values", () => {
      expect(() => {
        expect(false).toBeTruthy();
      }).toThrow();
      expect(() => {
        expect(0).toBeTruthy();
      }).toThrow();
      expect(() => {
        expect("").toBeTruthy();
      }).toThrow();
    });
  });

  describe("toBeFalsy", () => {
    it("should pass for falsy values", () => {
      expect(false).toBeFalsy();
      expect(0).toBeFalsy();
      expect(null).toBeFalsy();
      expect(undefined).toBeFalsy();
    });
    it("should fail for truthy values", () => {
      expect(() => {
        expect(true).toBeFalsy();
      }).toThrow();
      expect(() => {
        expect(1).toBeFalsy();
      }).toThrow();
      expect(() => {
        expect("hi").toBeFalsy();
      }).toThrow();
    });
  });

  describe("toBeNull", () => {
    it("should pass when value is strictly null", () => {
      expect(null).toBeNull();
    });
    it("should fail when value is not strictly null", () => {
      expect(() => {
        expect(undefined).toBeNull();
      }).toThrow();
      expect(() => {
        expect(0).toBeNull();
      }).toThrow();
      expect(() => {
        expect(false).toBeNull();
      }).toThrow();
    });
  });

  describe("toBeDefined", () => {
    it("should pass when value is defined", () => {
      expect(1).toBeDefined();
      expect("hello").toBeDefined();
      expect(null).toBeDefined();
      expect(false).toBeDefined();
    });
    it("should fail when value is undefined", () => {
      expect(() => {
        expect(undefined).toBeDefined();
      }).toThrow();
    });
  });

  describe("toBeUndefined", () => {
    it("should pass when value is undefined", () => {
      expect(undefined).toBeUndefined();
    });
    it("should fail when value is defined", () => {
      expect(() => {
        expect(null).toBeUndefined();
      }).toThrow();
      expect(() => {
        expect(0).toBeUndefined();
      }).toThrow();
    });
  });

  describe("toBeGreaterThan", () => {
    it("should pass when actual is greater than expected", () => {
      expect(5).toBeGreaterThan(3);
    });
    it("should fail when actual is not greater than expected", () => {
      expect(() => {
        expect(3).toBeGreaterThan(5);
      }).toThrow();
      expect(() => {
        expect(3).toBeGreaterThan(3);
      }).toThrow();
    });
    it("should reject non-numeric operands", () => {
      expect(() => {
        expect("5" as unknown as number).toBeGreaterThan(3);
      }).toThrow();
    });
  });

  describe("toBeLessThan", () => {
    it("should pass when actual is less than expected", () => {
      expect(3).toBeLessThan(5);
    });
    it("should fail when actual is not less than expected", () => {
      expect(() => {
        expect(5).toBeLessThan(3);
      }).toThrow();
      expect(() => {
        expect(3).toBeLessThan(3);
      }).toThrow();
    });
  });

  describe("toBeGreaterThanOrEqual", () => {
    it("should pass when actual is greater than or equal to expected", () => {
      expect(5).toBeGreaterThanOrEqual(3);
      expect(3).toBeGreaterThanOrEqual(3);
    });
    it("should fail when actual is less than expected", () => {
      expect(() => {
        expect(3).toBeGreaterThanOrEqual(5);
      }).toThrow();
    });
  });

  describe("toBeLessThanOrEqual", () => {
    it("should pass when actual is less than or equal to expected", () => {
      expect(3).toBeLessThanOrEqual(5);
      expect(3).toBeLessThanOrEqual(3);
    });
    it("should fail when actual is greater than expected", () => {
      expect(() => {
        expect(5).toBeLessThanOrEqual(3);
      }).toThrow();
    });
  });

  describe("toBeCloseTo", () => {
    it("should pass when values are close within the default precision", () => {
      expect(0.1 + 0.2).toBeCloseTo(0.3);
    });
    it("should respect a custom digit count", () => {
      expect(1.005).toBeCloseTo(1, 2);
      expect(() => {
        expect(1.005).toBeCloseTo(1, 3);
      }).toThrow();
    });
    it("should fail when values are not close", () => {
      expect(() => {
        expect(1).toBeCloseTo(2);
      }).toThrow();
    });
  });

  describe("toBeNaN", () => {
    it("should pass for NaN", () => {
      expect(NaN).toBeNaN();
      expect(0 / 0).toBeNaN();
    });
    it("should fail for non-NaN values", () => {
      expect(() => {
        expect(1).toBeNaN();
      }).toThrow();
    });
  });

  describe("toBeInstanceOf", () => {
    it("should pass when actual is an instance of the expected class", () => {
      expect(new Error("boom")).toBeInstanceOf(Error);
      expect([1, 2]).toBeInstanceOf(Array);
    });
    it("should fail when actual is not an instance of the expected class", () => {
      expect(() => {
        expect({}).toBeInstanceOf(Error);
      }).toThrow();
    });
  });

  describe("toHaveLength", () => {
    it("should pass when the length matches", () => {
      expect([1, 2, 3]).toHaveLength(3);
      expect("hello").toHaveLength(5);
    });
    it("should fail when the length does not match", () => {
      expect(() => {
        expect([1, 2]).toHaveLength(3);
      }).toThrow();
    });
    it("should reject a value without a numeric length", () => {
      expect(() => {
        expect({} as unknown as { length: number }).toHaveLength(0);
      }).toThrow();
    });
    it("should print only the first items of a long array in its message", () => {
      const names = Array.from({ length: 1258 }, (_, i) => `export_${i}`);
      expect(() => expect(names).toHaveLength(3)).toThrow(
        /^Expected \[\n {2}"export_0",\n[^]*\n {2}"export_99",\n {2}… 1158 more,\n\] to have length 3 but got 1258$/,
      );
      expect(() => expect(names).toContain("missing")).toThrow("… 1158 more");
    });
  });

  describe("toHaveProperty", () => {
    it("should pass when the nested property exists", () => {
      expect({ a: { b: { c: 1 } } }).toHaveProperty("a.b.c");
      expect({ a: [1, 2] }).toHaveProperty("a.1");
      expect({ a: 1 }).toHaveProperty(["a"]);
    });
    it("should pass when the value also matches", () => {
      expect({ a: { b: 1 } }).toHaveProperty("a.b", 1);
    });
    it("should fail when the value does not match", () => {
      expect(() => {
        expect({ a: { b: 1 } }).toHaveProperty("a.b", 2);
      }).toThrow();
    });
    it("should fail when the property does not exist", () => {
      expect(() => {
        expect({ a: 1 }).toHaveProperty("a.b");
      }).toThrow();
    });
  });

  describe("toMatchObject", () => {
    it("should pass when actual contains at least the expected shape", () => {
      expect({ a: 1, b: 2, nested: { x: 1, y: 2 } }).toMatchObject({ a: 1, nested: { x: 1 } });
    });
    it("should fail when a field differs", () => {
      expect(() => {
        expect({ a: 1 }).toMatchObject({ a: 2 });
      }).toThrow();
    });
    it("should fail when an expected field is missing", () => {
      expect(() => {
        expect({ a: 1 }).toMatchObject({ a: 1, b: 2 });
      }).toThrow();
    });
    it("should require the same length for arrays", () => {
      expect([1, 2]).toMatchObject([1, 2]);
      expect(() => {
        expect([1, 2]).toMatchObject([1, 2, 3]);
      }).toThrow();
    });
  });

  describe("toContain", () => {
    it("should pass when an array contains the expected item", () => {
      expect([1, 2, 3]).toContain(2);
    });
    it("should use strict equality, not deep equality, for object items", () => {
      // Matches Jest: toContain checks array items with ===; a structurally-equal but
      // distinct object does not count. toContainEqual below is the deep-equality version.
      expect(() => {
        expect([{ a: 1 }, { b: 2 }]).toContain({ a: 1 });
      }).toThrow();
    });
    it("should pass when a string contains the expected substring", () => {
      expect("hello world").toContain("world");
    });
    it("should pass when a Set contains the expected item", () => {
      expect(new Set([1, 2, 3])).toContain(2);
    });
    it("should fail when the item is absent", () => {
      expect(() => {
        expect([1, 2, 3]).toContain(4);
      }).toThrow();
      expect(() => {
        expect("hello world").toContain("bye");
      }).toThrow();
    });
  });

  describe("toContainEqual", () => {
    it("should pass using deep equality for object items", () => {
      expect([{ a: 1 }, { b: 2 }]).toContainEqual({ a: 1 });
    });
    it("should fail when no item deeply equals the expected value", () => {
      expect(() => {
        expect([{ a: 1 }, { b: 2 }]).toContainEqual({ a: 2 });
      }).toThrow();
    });
  });

  describe("not", () => {
    it("should invert the result of a matcher properly", () => {
      expect(2 + 2).not.toBe(5);
      expect("hello").not.toBe("bye");
    });
    it("should invert numeric and containment matchers", () => {
      expect(3).not.toBeGreaterThan(5);
      expect([1, 2, 3]).not.toContain(9);
    });
    it("should invert toHaveBeenCalled", () => {
      const target = { ping: () => undefined };
      const spy = fridaTest.spyOn(target, "ping");
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    });
    it("should fail when the underlying condition actually holds", () => {
      expect(() => {
        expect(2 + 2).not.toBe(4);
      }).toThrow();
    });
  });

  describe("resolves/rejects with the new matchers", () => {
    it("should apply toMatchObject and toHaveLength to a resolved value", async () => {
      await expect(Promise.resolve({ a: 1, b: 2 })).resolves.toMatchObject({ a: 1 });
      await expect(Promise.resolve([1, 2, 3])).resolves.toHaveLength(3);
    });
    it("should apply toBeInstanceOf to a rejected value", async () => {
      await expect(Promise.reject(new TypeError("bad"))).rejects.toBeInstanceOf(TypeError);
    });
  });
  describe("toMatch", () => {
    it("should pass when a string contains a substring or matches a RegExp", () => {
      expect("/data/data/org.example/files/db.sqlite").toMatch("org.example");
      expect("/data/data/org.example/files/db.sqlite").toMatch(/\.sqlite$/);
      expect("0x7ffd1234").not.toMatch(/^0x0/);
    });
    it("should fail when a string does not match", () => {
      expect(() => {
        expect("abc").toMatch("abd");
      }).toThrow('Expected "abc" to match "abd"');
      expect(() => {
        expect("abc").toMatch(/^b/);
      }).toThrow('Expected "abc" to match /^b/');
      expect(() => {
        expect("abc").not.toMatch(/b/);
      }).toThrow("not to match");
    });
    it("should give the same answer every time for a global RegExp", () => {
      const pattern = /a/g;
      expect("a").toMatch(pattern);
      expect("a").toMatch(pattern);
    });
    it("should reject a value that is not a string", () => {
      expect(() => {
        expect(42).toMatch("42");
      }).toThrow("toMatch() expects a string");
    });
    it("should work with resolves", async () => {
      await expect(Promise.resolve("hello world")).resolves.toMatch(/world/);
    });
  });

  describe("failure details for a diff", () => {
    type Details = { name?: string; matcher?: string; expected?: string; actual?: string };
    const failureOf = (assertion: () => void): Details => {
      try {
        assertion();
      } catch (error) {
        return error as Details;
      }
      throw new Error("expected the assertion to fail");
    };

    it("should carry the formatted expected and received values of toEqual", () => {
      const error = failureOf(() => expect({ b: [1, 2], a: "x" }).toEqual({ a: "x", b: [1, 3] }));
      expect(error.name).toBe("AssertionError");
      expect(error.matcher).toBe("toEqual");
      expect(error.expected).toBe('{\n  a: "x",\n  b: [\n    1,\n    3,\n  ],\n}');
      expect(error.actual).toBe('{\n  a: "x",\n  b: [\n    1,\n    2,\n  ],\n}');
    });
    it("should format values JSON loses, and Frida's own types", () => {
      const error = failureOf(() =>
        expect({ m: new Map([["k", 1]]), s: new Set([1]), u: [undefined], n: NaN, z: -0, p: ptr("0x1234"), i: int64(-5) } as unknown).toEqual({}),
      );
      expect(error.actual).toBe(
        '{\n  i: int64("-5"),\n  m: Map {\n    "k" => 1,\n  },\n  n: NaN,\n  p: ptr("0x1234"),\n  s: Set {\n    1,\n  },\n  u: [\n    undefined,\n  ],\n  z: -0,\n}',
      );
    });
    it("should leave out the undefined properties that toEqual and the mock matchers ignore", () => {
      const error = failureOf(() => expect({ type: "int", value: 42, name: undefined } as object).toEqual({ type: "int", value: 43 }));
      expect(error.expected).toBe('{\n  type: "int",\n  value: 43,\n}');
      expect(error.actual).toBe('{\n  type: "int",\n  value: 42,\n}');
      const nested = failureOf(() => expect({ a: { b: undefined, c: 1 } } as object).toEqual({ a: { c: 2, d: undefined } }));
      expect(nested.expected).toBe("{\n  a: {\n    c: 2,\n  },\n}");
      expect(nested.actual).toBe("{\n  a: {\n    c: 1,\n  },\n}");
      const mock = fn();
      mock({ flags: 1, mode: undefined });
      const expectedArgs = "[\n  {\n    flags: 2,\n  },\n]";
      const actualArgs = "[\n  {\n    flags: 1,\n  },\n]";
      expect(failureOf(() => expect(mock).toHaveBeenCalledWith({ flags: 2 }))).toMatchObject({ expected: expectedArgs, actual: actualArgs });
      expect(failureOf(() => expect(mock).toHaveBeenLastCalledWith({ flags: 2 }))).toMatchObject({ expected: expectedArgs, actual: actualArgs });
      expect(failureOf(() => expect(mock).toHaveBeenNthCalledWith(1, { flags: 2 }))).toMatchObject({ expected: expectedArgs, actual: actualArgs });
      expect(failureOf(() => expect({ a: { b: undefined, c: 1 } }).toHaveProperty("a", { c: 2 }))).toMatchObject({
        expected: "{\n  c: 2,\n}",
        actual: "{\n  c: 1,\n}",
      });
    });
    it("should keep undefined where it is the value compared", () => {
      expect(failureOf(() => expect<unknown>(undefined).toEqual(1))).toMatchObject({ expected: "1", actual: "undefined" });
      expect(failureOf(() => expect<unknown[]>([undefined, 1]).toEqual([undefined, 2])).actual).toBe("[\n  undefined,\n  1,\n]");
      // toMatchObject requires an expected property to exist, so an undefined one is a real difference.
      expect(failureOf(() => expect({ a: 1 } as object).toMatchObject({ a: 1, b: undefined })).expected).toBe("{\n  a: 1,\n  b: undefined,\n}");
    });
    it("should format binary data and circular references", () => {
      const circular: Record<string, unknown> = { name: "loop" };
      circular.self = circular;
      const error = failureOf(() => expect<unknown[]>([new Uint8Array([1, 255]).buffer, circular]).toEqual([]));
      expect(error.actual).toBe('[\n  ArrayBuffer [01 ff],\n  {\n    name: "loop",\n    self: [Circular],\n  },\n]');
    });
    it("should fail an assertion on a circular value instead of throwing a TypeError", () => {
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      expect(() => expect(circular).toEqual({ self: {} })).toThrow(/^Expected \{\n  self: \[Circular\],\n\} to equal/);
    });
    it("should carry the values of toBe, toMatch, toMatchObject and toHaveProperty", () => {
      expect(failureOf(() => expect(1).toBe(2))).toMatchObject({ matcher: "toBe", expected: "2", actual: "1" });
      expect(failureOf(() => expect("abc").toMatch(/^b/))).toMatchObject({ matcher: "toMatch", expected: "/^b/", actual: '"abc"' });
      expect(failureOf(() => expect({ a: 1, b: 2 }).toMatchObject({ a: 2 }))).toMatchObject({ matcher: "toMatchObject" });
      expect(failureOf(() => expect({ a: { b: 1 } }).toHaveProperty("a.b", 2))).toMatchObject({ expected: "2", actual: "1" });
    });
    it("should carry the arguments of the call that a mock matcher compared", () => {
      const mock = fn();
      mock("open", 0);
      expect(failureOf(() => expect(mock).toHaveBeenCalledWith("open", 1))).toMatchObject({
        matcher: "toHaveBeenCalledWith",
        expected: '[\n  "open",\n  1,\n]',
        actual: '[\n  "open",\n  0,\n]',
      });
    });
    it("should carry no values for a negated assertion or a check without a second value", () => {
      expect(failureOf(() => expect(1).not.toBe(1)).expected).toBeUndefined();
      expect(failureOf(() => expect(0).toBeTruthy()).expected).toBeUndefined();
      expect(failureOf(() => expect({ a: 1 }).toHaveProperty("b", 1)).expected).toBeUndefined();
    });
    it("should still be an Error, so toThrow(Error) keeps matching assertion failures", () => {
      expect(() => expect(1).toBe(2)).toThrow(Error);
    });
  });
});

export {};
