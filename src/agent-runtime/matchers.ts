import { bridgeObjectKind, describeThrown, formatValue, fridaRecord, fridaValueType, type BridgeObjectKind } from "./format.js";
import { isMock, type Mock } from "./mock.js";

export type Containable<T> = T extends readonly (infer U)[] ? U : T extends ReadonlySet<infer U> ? U : T extends string ? string : never;
export type Numeric<T> = T extends number ? number : never;

export type ErrorClass = new (...args: any[]) => Error;
export type ErrorMatch = string | RegExp | Error | ErrorClass;
export type Constructable = abstract new (...args: any[]) => unknown;
export type KeyPath = string | readonly (string | number)[];

export interface Assertions<T> {
  toBe(expected: T): void;
  toEqual(expected: T): void;
  toBeTruthy(): void;
  toBeFalsy(): void;
  toBeNull(): void;
  toBeDefined(): void;
  toBeUndefined(): void;
  toBeNaN(): void;
  toBeGreaterThan(expected: Numeric<T>): void;
  toBeGreaterThanOrEqual(expected: Numeric<T>): void;
  toBeLessThan(expected: Numeric<T>): void;
  toBeLessThanOrEqual(expected: Numeric<T>): void;
  toBeCloseTo(expected: Numeric<T>, numDigits?: number): void;
  toBeInstanceOf(expected: Constructable): void;
  toHaveLength(expected: number): void;
  toMatch(expected: string | RegExp): void;
  toHaveProperty(keyPath: KeyPath, ...valueArgs: [] | [unknown]): void;
  toMatchObject(expected: T extends readonly unknown[] ? T : Partial<T> | Record<string, unknown>): void;
  toContain(expected: Containable<T>): void;
  toContainEqual(expected: Containable<T>): void;
  toThrow(errorMatch?: ErrorMatch): void;
  toHaveBeenCalled(): void;
  toHaveBeenCalledTimes(expected: number): void;
  toHaveBeenCalledWith(...expected: unknown[]): void;
  toHaveBeenLastCalledWith(...expected: unknown[]): void;
  toHaveBeenNthCalledWith(n: number, ...expected: unknown[]): void;
}

export class AssertionError extends Error {
  matcher?: string;
  expected?: string;
  actual?: string;

  constructor(message: string, comparison?: Comparison) {
    super(message);
    this.name = "AssertionError";
    if (comparison !== undefined) {
      this.matcher = comparison.matcher;
      const options = { omitUndefinedProperties: comparison.ignoresUndefinedProperties };
      this.expected = formatValue(comparison.expected, options);
      this.actual = formatValue(comparison.actual, options);
    }
  }
}

interface Comparison {
  matcher: string;
  expected: unknown;
  actual: unknown;
  ignoresUndefinedProperties?: boolean;
}

function brief(value: unknown): string {
  return (typeof value === "object" || typeof value === "function") && value !== null ? formatValue(value) : String(value);
}

function looseValue(value: unknown): string {
  return formatValue(value, { omitUndefinedProperties: true });
}

const assert = (condition: boolean, message: string): void => {
  if (!condition) throw new AssertionError(message);
};

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, i) => byte === b[i]);
const viewBytes = (view: DataView): Uint8Array => new Uint8Array(view.buffer, view.byteOffset, view.byteLength);

type BridgeObject = { $isSameObject(other: object): boolean; class: BridgeObject; equals(other: object): boolean };

// Compare VM identity (JNI IsSameObject / ObjC handle), not app-level equals()/isEqual:.
function sameBridgeObject(a: object, b: object, kind: BridgeObjectKind): boolean {
  const wa = a as BridgeObject;
  const wb = b as BridgeObject;
  switch (kind) {
    case "java-object":
      return wa.$isSameObject(wb);
    case "java-class":
      return wa.class.$isSameObject(wb.class);
    case "objc":
      return wa.equals(wb);
  }
}

function valueEqual(a: object, b: object): boolean | undefined {
  const bridgeA = bridgeObjectKind(a);
  const bridgeB = bridgeObjectKind(b);
  if (bridgeA !== undefined || bridgeB !== undefined) return bridgeA === bridgeB && sameBridgeObject(a, b, bridgeA!);
  const fridaA = fridaValueType(a);
  const fridaB = fridaValueType(b);
  if (fridaA !== undefined || fridaB !== undefined) return fridaA === fridaB && (a as { equals(other: object): boolean }).equals(b);
  if (a instanceof ArrayBuffer || b instanceof ArrayBuffer) {
    return a instanceof ArrayBuffer && b instanceof ArrayBuffer && sameBytes(new Uint8Array(a), new Uint8Array(b));
  }
  if (a instanceof DataView || b instanceof DataView) return a instanceof DataView && b instanceof DataView && sameBytes(viewBytes(a), viewBytes(b));
  return undefined;
}

const isComparedByValue = (value: object): boolean =>
  fridaValueType(value) !== undefined || value instanceof ArrayBuffer || value instanceof DataView || bridgeObjectKind(value) !== undefined;

function comparable(a: object, b: object): [object, object] | undefined {
  const recordA = fridaRecord(a);
  const recordB = fridaRecord(b);
  if (recordA !== undefined && recordB !== undefined && recordA.type !== recordB.type) return undefined;
  return [recordA?.fields ?? a, recordB?.fields ?? b];
}

// Error.name and Error.message are non-enumerable.
const errorsDiffer = (a: object, b: object): boolean =>
  (a instanceof Error || b instanceof Error) && !(a instanceof Error && b instanceof Error && a.name === b.name && a.message === b.message);

// QuickJS attaches source location properties as enumerable keys on Error instances.
const ERROR_LOCATION_KEYS: ReadonlySet<string> = new Set(["fileName", "lineNumber", "columnNumber", "stack"]);

const comparedKeys = (value: object): string[] =>
  value instanceof Error ? Object.keys(value).filter((key) => !ERROR_LOCATION_KEYS.has(key)) : Object.keys(value);

const deepEqual = (a: unknown, b: unknown, seen: Array<[unknown, unknown]> = []): boolean => {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;

  const byValue = valueEqual(a, b);
  if (byValue !== undefined) return byValue;
  if (errorsDiffer(a, b)) return false;
  if (fridaRecord(a) !== undefined || fridaRecord(b) !== undefined) {
    const records = comparable(a, b);
    return records !== undefined && deepEqual(records[0], records[1], seen);
  }

  const tagA = Object.prototype.toString.call(a);
  const tagB = Object.prototype.toString.call(b);
  if (tagA !== tagB) return false;

  if (a instanceof Date) return a.getTime() === (b as Date).getTime();
  if (a instanceof RegExp) return a.source === (b as RegExp).source && a.flags === (b as RegExp).flags;

  if (seen.some(([sa, sb]) => sa === a && sb === b)) return true;
  const nextSeen: Array<[unknown, unknown]> = [...seen, [a, b]];

  if (a instanceof Map) {
    const bm = b as Map<unknown, unknown>;
    if (a.size !== bm.size) return false;
    for (const [key, val] of a) {
      if (!bm.has(key) || !deepEqual(val, bm.get(key), nextSeen)) return false;
    }
    return true;
  }

  if (a instanceof Set) {
    // Consume matched elements so duplicate-shaped items in `a` can't match the same item in `b`.
    const remaining = [...(b as Set<unknown>)];
    if (a.size !== remaining.length) return false;
    for (const val of a) {
      const index = remaining.findIndex((other) => deepEqual(val, other, nextSeen));
      if (index === -1) return false;
      remaining.splice(index, 1);
    }
    return true;
  }

  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const keysA = comparedKeys(ra).filter((k) => ra[k] !== undefined);
  const keysB = comparedKeys(rb).filter((k) => rb[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => deepEqual(ra[k], rb[k], nextSeen));
};

function assertIsNumber(value: unknown, label: string): asserts value is number {
  assert(typeof value === "number", `Expected ${label} to be a number`);
}

const partialMatch = (actual: unknown, expected: unknown, seen: Array<[unknown, unknown]> = []): boolean => {
  if (Object.is(actual, expected)) return true;
  if (typeof expected !== "object" || expected === null) return deepEqual(actual, expected);
  if (typeof actual !== "object" || actual === null) return false;
  if (fridaRecord(actual) !== undefined || fridaRecord(expected) !== undefined) {
    const records = comparable(actual, expected);
    return records !== undefined && partialMatch(records[0], records[1], seen);
  }
  if (expected instanceof Date || expected instanceof RegExp || expected instanceof Map || expected instanceof Set || isComparedByValue(expected)) {
    return deepEqual(actual, expected);
  }
  if (expected instanceof Error && errorsDiffer(actual, expected)) return false;

  if (seen.some(([sa, se]) => sa === actual && se === expected)) return true;
  const nextSeen: Array<[unknown, unknown]> = [...seen, [actual, expected]];

  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    return expected.every((item, i) => partialMatch(actual[i], item, nextSeen));
  }

  const ra = actual as Record<string, unknown>;
  const re = expected as Record<string, unknown>;
  return comparedKeys(re).every((key) => Object.hasOwn(ra, key) && partialMatch(ra[key], re[key], nextSeen));
};

function parseKeyPath(keyPath: KeyPath): Array<string | number> {
  if (Array.isArray(keyPath)) return [...keyPath];
  return (keyPath as string).split(".").map((segment) => (/^\d+$/.test(segment) ? Number(segment) : segment));
}

function resolvePath(obj: unknown, path: readonly (string | number)[]): { found: boolean; value: unknown } {
  let current = obj;
  for (const key of path) {
    if (current === null || current === undefined || (typeof current !== "object" && typeof current !== "function")) {
      return { found: false, value: undefined };
    }
    const container = current as Record<string | number, unknown>;
    if (!(key in container)) return { found: false, value: undefined };
    current = container[key];
  }
  return { found: true, value: current };
}

export function matchesThrown(caught: unknown, errorMatch: ErrorMatch): boolean {
  if (typeof errorMatch === "string") {
    const message = caught instanceof Error ? caught.message : String(caught);
    return message.includes(errorMatch);
  }
  if (errorMatch instanceof RegExp) {
    const message = caught instanceof Error ? caught.message : String(caught);
    return errorMatch.test(message);
  }
  if (errorMatch instanceof Error) {
    return caught instanceof Error && caught.message === errorMatch.message;
  }
  return caught instanceof errorMatch;
}

export function describeCaught(caught: unknown): string {
  try {
    if (caught instanceof Error) return `${caught.constructor.name}: "${caught.message}"`;
  } catch {
    // A revoked Proxy throws on instanceof; a hostile Error on its getters. formatValue copes with both.
  }
  return looseValue(caught);
}

function describeErrorMatch(errorMatch: ErrorMatch): string {
  if (typeof errorMatch === "string") return `a message including "${errorMatch}"`;
  if (errorMatch instanceof RegExp) return `a message matching ${errorMatch}`;
  if (errorMatch instanceof Error) return `${errorMatch.constructor.name}: "${errorMatch.message}"`;
  return `an instance of ${errorMatch.name}`;
}

export function createMatcher<T>(actual: T, negated = false): Assertions<T> {
  // Messages are built only on failure: formatting a value can be slow or hit a hostile Proxy or getter.
  const check = (condition: boolean, message: () => string): void => {
    if (negated ? condition : !condition) throw new AssertionError(message());
  };
  const compare = (condition: boolean, message: () => string, comparison?: () => Comparison): void => {
    if (negated ? condition : !condition) throw new AssertionError(message(), negated ? undefined : comparison?.());
  };
  // Deep comparisons read properties and prototypes, which a revoked Proxy or a getter can make throw.
  const compute = <R>(matcher: string, test: () => R): R => {
    try {
      return test();
    } catch (error) {
      throw new AssertionError(`${matcher}() could not compare the values: ${describeThrown(error)}`);
    }
  };
  const phrase = negated ? "not to" : "to";

  return {
    toBe: (expected) =>
      compare(
        Object.is(actual, expected),
        () => `Expected ${brief(actual)} ${phrase} be ${brief(expected)}`,
        () => ({ matcher: "toBe", expected, actual }),
      ),

    toEqual: (expected) =>
      compare(
        compute("toEqual", () => deepEqual(actual, expected)),
        () => `Expected ${looseValue(actual)} ${phrase} equal ${looseValue(expected)}`,
        () => ({ matcher: "toEqual", expected, actual, ignoresUndefinedProperties: true }),
      ),

    toBeTruthy: () => check(Boolean(actual), () => `Expected ${brief(actual)} ${phrase} be truthy`),
    toBeFalsy: () => check(!actual, () => `Expected ${brief(actual)} ${phrase} be falsy`),
    toBeNull: () => check(actual === null, () => `Expected ${brief(actual)} ${phrase} be null`),
    toBeDefined: () => check(actual !== undefined, () => `Expected ${brief(actual)} ${phrase} be defined`),
    toBeUndefined: () => check(actual === undefined, () => `Expected ${brief(actual)} ${phrase} be undefined`),
    toBeNaN: () => check(typeof actual === "number" && Number.isNaN(actual), () => `Expected ${brief(actual)} ${phrase} be NaN`),

    toBeGreaterThan: (expected) => {
      assertIsNumber(actual, "actual");
      assertIsNumber(expected, "expected");
      check(actual > expected, () => `Expected ${actual} ${phrase} be greater than ${expected}`);
    },

    toBeGreaterThanOrEqual: (expected) => {
      assertIsNumber(actual, "actual");
      assertIsNumber(expected, "expected");
      check(actual >= expected, () => `Expected ${actual} ${phrase} be greater than or equal to ${expected}`);
    },

    toBeLessThan: (expected) => {
      assertIsNumber(actual, "actual");
      assertIsNumber(expected, "expected");
      check(actual < expected, () => `Expected ${actual} ${phrase} be less than ${expected}`);
    },

    toBeLessThanOrEqual: (expected) => {
      assertIsNumber(actual, "actual");
      assertIsNumber(expected, "expected");
      check(actual <= expected, () => `Expected ${actual} ${phrase} be less than or equal to ${expected}`);
    },

    toBeCloseTo: (expected, numDigits = 2) => {
      assertIsNumber(actual, "actual");
      assertIsNumber(expected, "expected");
      const pass = Math.abs(expected - actual) < Math.pow(10, -numDigits) / 2;
      check(pass, () => `Expected ${actual} ${phrase} be close to ${expected} (within ${numDigits} digit(s))`);
    },

    toBeInstanceOf: (expected) => {
      assert(typeof expected === "function", "Expected a constructor");
      check(actual instanceof expected, () => `Expected ${describeCaught(actual)} ${phrase} be an instance of ${expected.name}`);
    },

    toHaveLength: (expected) => {
      const length = (actual as { length?: unknown } | null | undefined)?.length;
      assertIsNumber(length, "actual.length");
      check(length === expected, () => `Expected ${describeCaught(actual)} ${phrase} have length ${expected} but got ${length}`);
    },

    toMatch: (expected) => {
      assert(typeof expected === "string" || expected instanceof RegExp, "Expected a string or RegExp to match against");
      if (typeof actual !== "string") throw new AssertionError(`toMatch() expects a string but received ${describeCaught(actual)}`);
      const text = actual as string;
      // Clone RegExp so stateful /g or /y lastIndex doesn't affect repeated checks.
      const matches = typeof expected === "string" ? text.includes(expected) : new RegExp(expected.source, expected.flags).test(text);
      compare(
        matches,
        () => `Expected ${formatValue(text)} ${phrase} match ${typeof expected === "string" ? formatValue(expected) : String(expected)}`,
        () => ({ matcher: "toMatch", expected, actual }),
      );
    },

    toHaveProperty: (keyPath, ...valueArgs) => {
      const path = parseKeyPath(keyPath);
      assert(path.length > 0, "Expected a non-empty key path");
      const hasValueArg = valueArgs.length > 0;
      const { found, value, pass } = compute("toHaveProperty", () => {
        const resolved = resolvePath(actual, path);
        return { ...resolved, pass: hasValueArg ? resolved.found && deepEqual(resolved.value, valueArgs[0]) : resolved.found };
      });
      compare(
        pass,
        () =>
          hasValueArg
            ? `Expected ${describeCaught(actual)} ${phrase} have property "${path.join(".")}" with value ${looseValue(valueArgs[0])} but got ${found ? looseValue(value) : "no such property"}`
            : `Expected ${describeCaught(actual)} ${phrase} have property "${path.join(".")}"`,
        hasValueArg && found
          ? () => ({ matcher: "toHaveProperty", expected: valueArgs[0], actual: value, ignoresUndefinedProperties: true })
          : undefined,
      );
    },

    toMatchObject: (expected) => {
      assert(typeof actual === "object" && actual !== null, "Expected an object or array");
      compare(
        compute("toMatchObject", () => partialMatch(actual, expected)),
        () => `Expected ${formatValue(actual)} ${phrase} match object ${formatValue(expected)}`,
        () => ({ matcher: "toMatchObject", expected, actual }),
      );
    },

    toContain: (expected) => {
      assert(typeof actual === "string" || Array.isArray(actual) || actual instanceof Set, "Expected an array, Set, or string");
      const contains =
        typeof actual === "string"
          ? actual.includes(expected as string)
          : actual instanceof Set
            ? actual.has(expected)
            : (actual as readonly unknown[]).includes(expected);
      check(contains, () => `Expected ${formatValue(actual)} ${phrase} contain ${formatValue(expected)}`);
    },

    toContainEqual: (expected) => {
      assert(Array.isArray(actual) || actual instanceof Set, "Expected an array or Set");
      const items = actual instanceof Set ? [...actual] : (actual as readonly unknown[]);
      const contains = compute("toContainEqual", () => items.some((item) => deepEqual(item, expected)));
      check(contains, () => `Expected ${looseValue(actual)} ${phrase} contain an item equal to ${looseValue(expected)}`);
    },

    toThrow: (errorMatch) => {
      assert(typeof actual === "function", "Expected a function");
      let caught: unknown;
      let threw = false;
      let result: unknown;
      try {
        result = (actual as () => unknown)();
      } catch (e) {
        threw = true;
        caught = e;
      }

      if (!threw && result != null && typeof (result as PromiseLike<unknown>).then === "function") {
        // Suppress unhandled rejection on the returned promise.
        void Promise.resolve(result as PromiseLike<unknown>).catch(() => {});
        throw new Error("toThrow() received a function returning a Promise; use await expect(fn()).rejects.toThrow(...) instead");
      }

      if (errorMatch === undefined) {
        check(threw, () => `Expected function ${phrase} throw`);
        return;
      }
      const matches = threw && matchesThrown(caught, errorMatch);
      check(matches, () =>
        threw
          ? `Expected function ${phrase} throw ${describeErrorMatch(errorMatch)} but got ${describeCaught(caught)}`
          : `Expected function ${phrase} throw`,
      );
    },

    toHaveBeenCalled: () => {
      assert(isMock(actual), "Expected a mock function created with fn() or spyOn()");
      check((actual as Mock).mock.calls.length > 0, () => `Expected mock ${phrase} have been called`);
    },

    toHaveBeenCalledTimes: (expected: number) => {
      assert(isMock(actual), "Expected a mock function created with fn() or spyOn()");
      const count = (actual as Mock).mock.calls.length;
      check(count === expected, () => `Expected mock ${phrase} have been called ${expected} time(s) but it was called ${count} time(s)`);
    },

    toHaveBeenCalledWith: (...expected: unknown[]) => {
      assert(isMock(actual), "Expected a mock function created with fn() or spyOn()");
      const calls = (actual as Mock).mock.calls;
      const match = compute("toHaveBeenCalledWith", () => calls.some((args) => deepEqual(args, expected)));
      compare(
        match,
        () => `Expected mock ${phrase} have been called with ${looseValue(expected)} but got ${looseValue(calls)}`,
        calls.length > 0
          ? () => ({
              matcher: "toHaveBeenCalledWith",
              expected: calls.length > 1 ? calls.map(() => expected) : expected,
              actual: calls.length > 1 ? calls : calls[0],
              ignoresUndefinedProperties: true,
            })
          : undefined,
      );
    },

    toHaveBeenLastCalledWith: (...expected: unknown[]) => {
      assert(isMock(actual), "Expected a mock function created with fn() or spyOn()");
      const calls = (actual as Mock).mock.calls;
      const last = calls[calls.length - 1];
      const match = calls.length > 0 && compute("toHaveBeenLastCalledWith", () => deepEqual(last, expected));
      compare(
        match,
        () =>
          `Expected mock ${phrase} have last been called with ${looseValue(expected)} but got ${calls.length > 0 ? looseValue(last) : "no calls"}`,
        calls.length > 0 ? () => ({ matcher: "toHaveBeenLastCalledWith", expected, actual: last, ignoresUndefinedProperties: true }) : undefined,
      );
    },

    toHaveBeenNthCalledWith: (n: number, ...expected: unknown[]) => {
      assert(isMock(actual), "Expected a mock function created with fn() or spyOn()");
      assert(Number.isInteger(n) && n >= 1, "Expected the call index to be a positive integer");
      const calls = (actual as Mock).mock.calls;
      const call = calls[n - 1];
      const match = call !== undefined && compute("toHaveBeenNthCalledWith", () => deepEqual(call, expected));
      compare(
        match,
        () =>
          `Expected mock ${phrase} have been called on call ${n} with ${looseValue(expected)} but got ${call !== undefined ? looseValue(call) : "no such call"}`,
        call !== undefined ? () => ({ matcher: "toHaveBeenNthCalledWith", expected, actual: call, ignoresUndefinedProperties: true }) : undefined,
      );
    },
  };
}
