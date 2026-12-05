import { formatValue } from "./format.js";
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

/**
 * A failed assertion. For matchers that compare two values it also carries both, formatted one property per line,
 * so the host can show a diff; they are left out when the assertion was negated (`.not`), where they are the same.
 */
export class AssertionError extends Error {
  matcher?: string;
  expected?: string;
  actual?: string;

  constructor(message: string, comparison?: Comparison) {
    super(message);
    this.name = "AssertionError";
    if (comparison !== undefined) {
      this.matcher = comparison.matcher;
      this.expected = formatValue(comparison.expected);
      this.actual = formatValue(comparison.actual);
    }
  }
}

interface Comparison {
  matcher: string;
  expected: unknown;
  actual: unknown;
}

/** JSON.stringify for messages, which can't fail: values it rejects (circular, BigInt) are formatted instead. */
function stringify(value: unknown, _replacer?: null, space?: number): string {
  try {
    // String(): JSON.stringify returns undefined for undefined and functions, which messages always printed as such.
    return String(JSON.stringify(value, null, space));
  } catch {
    return formatValue(value);
  }
}

const assert = (condition: boolean, message: string): void => {
  if (!condition) throw new AssertionError(message);
};

const deepEqual = (a: unknown, b: unknown, seen: Array<[unknown, unknown]> = []): boolean => {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;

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
    // Match each element of `a` against a distinct, not-yet-consumed element of
    // `b` (rather than `some`), so a value appearing twice in `a` can't both be
    // satisfied by the same single matching element in `b`.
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
  const keysA = Object.keys(ra).filter((k) => ra[k] !== undefined);
  const keysB = Object.keys(rb).filter((k) => rb[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => deepEqual(ra[k], rb[k], nextSeen));
};

function assertIsNumber(value: unknown, label: string): asserts value is number {
  assert(typeof value === "number", `Expected ${label} to be a number`);
}

// Asymmetric: every key `expected` has must deep-match on `actual`, but `actual` may have extra keys.
// Arrays are the exception - they must match length-for-length, each element compared the same way.
const partialMatch = (actual: unknown, expected: unknown, seen: Array<[unknown, unknown]> = []): boolean => {
  if (Object.is(actual, expected)) return true;
  if (typeof expected !== "object" || expected === null) return deepEqual(actual, expected);
  if (typeof actual !== "object" || actual === null) return false;
  if (expected instanceof Date || expected instanceof RegExp || expected instanceof Map || expected instanceof Set) {
    return deepEqual(actual, expected);
  }

  if (seen.some(([sa, se]) => sa === actual && se === expected)) return true;
  const nextSeen: Array<[unknown, unknown]> = [...seen, [actual, expected]];

  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    return expected.every((item, i) => partialMatch(actual[i], item, nextSeen));
  }

  const ra = actual as Record<string, unknown>;
  const re = expected as Record<string, unknown>;
  return Object.keys(re).every((key) => Object.hasOwn(ra, key) && partialMatch(ra[key], re[key], nextSeen));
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
  return caught instanceof Error ? `${caught.constructor.name}: "${caught.message}"` : stringify(caught);
}

function describeErrorMatch(errorMatch: ErrorMatch): string {
  if (typeof errorMatch === "string") return `a message including "${errorMatch}"`;
  if (errorMatch instanceof RegExp) return `a message matching ${errorMatch}`;
  if (errorMatch instanceof Error) return `${errorMatch.constructor.name}: "${errorMatch.message}"`;
  return `an instance of ${errorMatch.name}`;
}

export function createMatcher<T>(actual: T, negated = false): Assertions<T> {
  const check = (condition: boolean, message: string): void => assert(negated ? !condition : condition, message);
  // Like check(), but a failure also carries the two values compared, for a diff.
  const compare = (condition: boolean, message: string, comparison: Comparison | undefined): void => {
    if (negated ? condition : !condition) throw new AssertionError(message, negated ? undefined : comparison);
  };
  const phrase = negated ? "not to" : "to";

  return {
    toBe: (expected) =>
      compare(Object.is(actual, expected), `Expected ${String(actual)} ${phrase} be ${String(expected)}`, { matcher: "toBe", expected, actual }),

    toEqual: (expected) =>
      compare(deepEqual(actual, expected), `Expected ${stringify(actual, null, 2)} ${phrase} equal ${stringify(expected, null, 2)}`, {
        matcher: "toEqual",
        expected,
        actual,
      }),

    toBeTruthy: () => check(Boolean(actual), `Expected ${String(actual)} ${phrase} be truthy`),
    toBeFalsy: () => check(!actual, `Expected ${String(actual)} ${phrase} be falsy`),
    toBeNull: () => check(actual === null, `Expected ${String(actual)} ${phrase} be null`),
    toBeDefined: () => check(actual !== undefined, `Expected ${String(actual)} ${phrase} be defined`),
    toBeUndefined: () => check(actual === undefined, `Expected ${String(actual)} ${phrase} be undefined`),
    toBeNaN: () => check(typeof actual === "number" && Number.isNaN(actual), `Expected ${String(actual)} ${phrase} be NaN`),

    toBeGreaterThan: (expected) => {
      assertIsNumber(actual, "actual");
      assertIsNumber(expected, "expected");
      check(actual > expected, `Expected ${actual} ${phrase} be greater than ${expected}`);
    },

    toBeGreaterThanOrEqual: (expected) => {
      assertIsNumber(actual, "actual");
      assertIsNumber(expected, "expected");
      check(actual >= expected, `Expected ${actual} ${phrase} be greater than or equal to ${expected}`);
    },

    toBeLessThan: (expected) => {
      assertIsNumber(actual, "actual");
      assertIsNumber(expected, "expected");
      check(actual < expected, `Expected ${actual} ${phrase} be less than ${expected}`);
    },

    toBeLessThanOrEqual: (expected) => {
      assertIsNumber(actual, "actual");
      assertIsNumber(expected, "expected");
      check(actual <= expected, `Expected ${actual} ${phrase} be less than or equal to ${expected}`);
    },

    toBeCloseTo: (expected, numDigits = 2) => {
      assertIsNumber(actual, "actual");
      assertIsNumber(expected, "expected");
      const pass = Math.abs(expected - actual) < Math.pow(10, -numDigits) / 2;
      check(pass, `Expected ${actual} ${phrase} be close to ${expected} (within ${numDigits} digit(s))`);
    },

    toBeInstanceOf: (expected) => {
      assert(typeof expected === "function", "Expected a constructor");
      check(actual instanceof expected, `Expected ${describeCaught(actual)} ${phrase} be an instance of ${expected.name}`);
    },

    toHaveLength: (expected) => {
      const length = (actual as { length?: unknown } | null | undefined)?.length;
      assertIsNumber(length, "actual.length");
      check(length === expected, `Expected ${describeCaught(actual)} ${phrase} have length ${expected} but got ${length}`);
    },

    toMatch: (expected) => {
      assert(typeof expected === "string" || expected instanceof RegExp, "Expected a string or RegExp to match against");
      assert(typeof actual === "string", `toMatch() expects a string but received ${describeCaught(actual)}`);
      const text = actual as string;
      // A fresh RegExp, so a /g or /y pattern's lastIndex can't make repeated checks disagree.
      const matches = typeof expected === "string" ? text.includes(expected) : new RegExp(expected.source, expected.flags).test(text);
      compare(matches, `Expected ${stringify(text)} ${phrase} match ${typeof expected === "string" ? stringify(expected) : String(expected)}`, {
        matcher: "toMatch",
        expected,
        actual,
      });
    },

    toHaveProperty: (keyPath, ...valueArgs) => {
      const path = parseKeyPath(keyPath);
      assert(path.length > 0, "Expected a non-empty key path");
      const { found, value } = resolvePath(actual, path);
      const hasValueArg = valueArgs.length > 0;
      const pass = hasValueArg ? found && deepEqual(value, valueArgs[0]) : found;
      compare(
        pass,
        hasValueArg
          ? `Expected ${describeCaught(actual)} ${phrase} have property "${path.join(".")}" with value ${stringify(valueArgs[0])} but got ${found ? stringify(value) : "no such property"}`
          : `Expected ${describeCaught(actual)} ${phrase} have property "${path.join(".")}"`,
        hasValueArg && found ? { matcher: "toHaveProperty", expected: valueArgs[0], actual: value } : undefined,
      );
    },

    toMatchObject: (expected) => {
      assert(typeof actual === "object" && actual !== null, "Expected an object or array");
      compare(partialMatch(actual, expected), `Expected ${stringify(actual, null, 2)} ${phrase} match object ${stringify(expected, null, 2)}`, {
        matcher: "toMatchObject",
        expected,
        actual,
      });
    },

    toContain: (expected) => {
      assert(typeof actual === "string" || Array.isArray(actual) || actual instanceof Set, "Expected an array, Set, or string");
      const contains =
        typeof actual === "string"
          ? actual.includes(expected as string)
          : actual instanceof Set
            ? actual.has(expected)
            : (actual as readonly unknown[]).includes(expected);
      check(contains, `Expected ${stringify(actual)} ${phrase} contain ${stringify(expected)}`);
    },

    toContainEqual: (expected) => {
      assert(Array.isArray(actual) || actual instanceof Set, "Expected an array or Set");
      const items = actual instanceof Set ? [...actual] : (actual as readonly unknown[]);
      const contains = items.some((item) => deepEqual(item, expected));
      check(contains, `Expected ${stringify(actual)} ${phrase} contain an item equal to ${stringify(expected)}`);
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
        // Avoid leaving the caller's promise unhandled while we redirect them to .rejects.
        void Promise.resolve(result as PromiseLike<unknown>).catch(() => {});
        throw new Error("toThrow() received a function returning a Promise; use await expect(fn()).rejects.toThrow(...) instead");
      }

      if (errorMatch === undefined) {
        check(threw, `Expected function ${phrase} throw`);
        return;
      }
      const matches = threw && matchesThrown(caught, errorMatch);
      check(
        matches,
        threw
          ? `Expected function ${phrase} throw ${describeErrorMatch(errorMatch)} but got ${describeCaught(caught)}`
          : `Expected function ${phrase} throw`,
      );
    },

    toHaveBeenCalled: () => {
      assert(isMock(actual), "Expected a mock function created with fn() or spyOn()");
      check((actual as Mock).mock.calls.length > 0, `Expected mock ${phrase} have been called`);
    },

    toHaveBeenCalledTimes: (expected: number) => {
      assert(isMock(actual), "Expected a mock function created with fn() or spyOn()");
      const count = (actual as Mock).mock.calls.length;
      check(count === expected, `Expected mock ${phrase} have been called ${expected} time(s) but it was called ${count} time(s)`);
    },

    toHaveBeenCalledWith: (...expected: unknown[]) => {
      assert(isMock(actual), "Expected a mock function created with fn() or spyOn()");
      const calls = (actual as Mock).mock.calls;
      const match = calls.some((args) => deepEqual(args, expected));
      // With one call, diff against its arguments; with several, against the list of all calls.
      compare(
        match,
        `Expected mock ${phrase} have been called with ${stringify(expected)} but got ${stringify(calls)}`,
        calls.length > 0
          ? {
              matcher: "toHaveBeenCalledWith",
              expected: calls.length > 1 ? calls.map(() => expected) : expected,
              actual: calls.length > 1 ? calls : calls[0],
            }
          : undefined,
      );
    },

    toHaveBeenLastCalledWith: (...expected: unknown[]) => {
      assert(isMock(actual), "Expected a mock function created with fn() or spyOn()");
      const calls = (actual as Mock).mock.calls;
      const last = calls[calls.length - 1];
      const match = calls.length > 0 && deepEqual(last, expected);
      compare(
        match,
        `Expected mock ${phrase} have last been called with ${stringify(expected)} but got ${calls.length > 0 ? stringify(last) : "no calls"}`,
        calls.length > 0 ? { matcher: "toHaveBeenLastCalledWith", expected, actual: last } : undefined,
      );
    },

    toHaveBeenNthCalledWith: (n: number, ...expected: unknown[]) => {
      assert(isMock(actual), "Expected a mock function created with fn() or spyOn()");
      assert(Number.isInteger(n) && n >= 1, "Expected the call index to be a positive integer");
      const calls = (actual as Mock).mock.calls;
      const call = calls[n - 1];
      const match = call !== undefined && deepEqual(call, expected);
      compare(
        match,
        `Expected mock ${phrase} have been called on call ${n} with ${stringify(expected)} but got ${call !== undefined ? stringify(call) : "no such call"}`,
        call !== undefined ? { matcher: "toHaveBeenNthCalledWith", expected, actual: call } : undefined,
      );
    },
  };
}
