import {
  bridgeObjectKind,
  describeThrown,
  enumerableSymbols,
  formatValue,
  fridaRecord,
  fridaValueType,
  isNativePrototype,
  type BridgeObjectKind,
} from "./format.js";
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

function looseValue(value: unknown): string {
  return formatValue(value, { omitUndefinedProperties: true });
}

const assert = (condition: boolean, message: string): void => {
  if (!condition) throw new AssertionError(message);
};

function sameItems(a: ArrayLike<unknown>, b: ArrayLike<unknown>): boolean {
  const { length } = a;
  if (length !== b.length) return false;
  const isFloat = Object.prototype.toString.call(a).startsWith("[object Float");
  for (let i = 0; i < length; i++) {
    // The operator is faster than the call, which only the NaN and -0 of floating-point numbers need.
    if (isFloat ? !Object.is(a[i], b[i]) : a[i] !== b[i]) return false;
  }
  return true;
}

const viewBytes = (view: DataView): Uint8Array => new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
const isSharedArrayBuffer = (value: object): boolean => typeof SharedArrayBuffer === "function" && value instanceof SharedArrayBuffer;
const isTypedArray = (value: object): value is Uint8Array => ArrayBuffer.isView(value) && !(value instanceof DataView);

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

function valueEqual(a: object, b: object, plain: boolean): boolean | undefined {
  const bridgeA = bridgeObjectKind(a);
  const bridgeB = bridgeObjectKind(b);
  if (bridgeA !== undefined || bridgeB !== undefined) return bridgeA === bridgeB && sameBridgeObject(a, b, bridgeA!);
  if (plain) return undefined;
  const fridaA = fridaValueType(a);
  const fridaB = fridaValueType(b);
  if (fridaA !== undefined || fridaB !== undefined) return fridaA === fridaB && (a as { equals(other: object): boolean }).equals(b);
  if (a instanceof ArrayBuffer || b instanceof ArrayBuffer) {
    return a instanceof ArrayBuffer && b instanceof ArrayBuffer && sameItems(new Uint8Array(a), new Uint8Array(b));
  }
  if (isSharedArrayBuffer(a) || isSharedArrayBuffer(b)) {
    return isSharedArrayBuffer(a) && isSharedArrayBuffer(b) && sameItems(new Uint8Array(a as ArrayBuffer), new Uint8Array(b as ArrayBuffer));
  }
  if (a instanceof DataView || b instanceof DataView) return a instanceof DataView && b instanceof DataView && sameItems(viewBytes(a), viewBytes(b));
  return undefined;
}

const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

// These can't be instances of a class that needs a comparison of its own.
function isPlain(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === Array.prototype || prototype === null;
}

const isBoxed = (value: object): boolean =>
  value instanceof Number || value instanceof String || value instanceof Boolean || value instanceof Symbol || value instanceof BigInt;

// The instances of these are described by their properties, or have a comparison of their own.
const STRUCTURAL_CLASSES = ["Object", "Array", "Error", "Iterator", "Number", "String", "Boolean", "Symbol", "BigInt"];
// The instances of these are equal in Jest, although they hide their state.
const OPAQUE_STANDARD_CLASSES = ["Promise", "WeakRef", "WeakMap", "WeakSet", "FinalizationRegistry"];
const STANDARD_CLASSES: ReadonlySet<unknown> = new Set([...STRUCTURAL_CLASSES, ...OPAQUE_STANDARD_CLASSES]);

// The classes of Frida. This module loads before the test files, which can add their own classes to globalThis.
const NATIVE_PROTOTYPES: ReadonlySet<object> = new Set(
  Object.getOwnPropertyNames(globalThis)
    .filter((name) => !STANDARD_CLASSES.has(name))
    .map((name) => Object.getOwnPropertyDescriptor(globalThis, name)?.value?.prototype)
    .filter(isObject),
);

const STANDARD_PROTOTYPES: ReadonlySet<object> = new Set(
  [...STANDARD_CLASSES].map((name) => (globalThis as Record<string, any>)[name as string]?.prototype).filter(isObject),
);
const isIterator = (value: object): boolean => Symbol.iterator in value || Symbol.asyncIterator in value;

// An object of Frida without keys (e.g. a File) doesn't show its state, so it can only equal itself.
function hidesItsState(value: object): boolean {
  if (isPlain(value) || value instanceof Error || comparedKeys(value).length > 0) return false;
  for (let prototype = Object.getPrototypeOf(value); prototype !== null; prototype = Object.getPrototypeOf(prototype)) {
    if (NATIVE_PROTOTYPES.has(prototype)) return true;
    // The classes of some objects, e.g. the listeners of Interceptor, aren't on globalThis.
    if (!STANDARD_PROTOTYPES.has(prototype) && isNativePrototype(prototype) && !isIterator(value)) return true;
  }
  return false;
}

const isComparedAsAWhole = (value: object): boolean =>
  bridgeObjectKind(value) !== undefined ||
  (!isPlain(value) &&
    (fridaValueType(value) !== undefined ||
      value instanceof Date ||
      value instanceof RegExp ||
      value instanceof Map ||
      value instanceof Set ||
      value instanceof ArrayBuffer ||
      value instanceof DataView ||
      isBoxed(value) ||
      hidesItsState(value)));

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
const ERROR_LOCATION_KEYS: ReadonlySet<PropertyKey> = new Set(["fileName", "lineNumber", "columnNumber", "stack"]);

function comparedKeys(value: object): PropertyKey[] {
  const names = Object.keys(value);
  const symbols = enumerableSymbols(value);
  const keys: PropertyKey[] = symbols.length === 0 ? names : [...names, ...symbols];
  return value instanceof Error ? keys.filter((key) => !ERROR_LOCATION_KEYS.has(key)) : keys;
}

// The pairs that are compared, or being compared further up. Taking them as equal ends a cycle, and compares a shared object only once.
class SeenPairs {
  private readonly partners = new Map<object, Set<object>>();
  private readonly added: Array<[object, object]> = [];

  get size(): number {
    return this.added.length;
  }

  has(a: object, b: object): boolean {
    return this.partners.get(a)?.has(b) === true;
  }

  add(a: object, b: object): void {
    const partners = this.partners.get(a);
    if (partners === undefined) this.partners.set(a, new Set([b]));
    else partners.add(b);
    this.added.push([a, b]);
  }

  // Once a pair differs, the pairs found equal below it don't count: they can rest on the assumption that it is equal.
  forgetFrom(size: number): void {
    for (const [a, b] of this.added.splice(size)) this.partners.get(a)?.delete(b);
  }
}

function deepEqual(a: unknown, b: unknown, seen?: SeenPairs): boolean {
  if (Object.is(a, b)) return true;
  if (!isObject(a) || !isObject(b)) return false;

  const plain = isPlain(a) && isPlain(b);
  const byValue = valueEqual(a, b, plain);
  if (byValue !== undefined) return byValue;
  if (!plain) {
    if (errorsDiffer(a, b)) return false;
    if (fridaRecord(a) !== undefined || fridaRecord(b) !== undefined) {
      const records = comparable(a, b);
      return records !== undefined && deepEqual(records[0], records[1], seen);
    }
  }
  if (Object.prototype.toString.call(a) !== Object.prototype.toString.call(b)) return false;
  if (!plain) {
    if (a instanceof Date) return a.getTime() === (b as Date).getTime();
    if (a instanceof RegExp) return a.source === (b as RegExp).source && a.flags === (b as RegExp).flags;
  }

  if (seen?.has(a, b)) return true;
  const isCollection = a instanceof Map || a instanceof Set;
  const nested = isCollection ? [] : keysOfNestedValues(a, b);
  if (nested === undefined) return false;
  if (!isCollection && nested.length === 0) return true;

  seen ??= new SeenPairs();
  const { size } = seen;
  seen.add(a, b);
  const equal =
    a instanceof Map
      ? sameEntries(a, b as Map<unknown, unknown>, seen)
      : a instanceof Set
        ? sameMembers(a, b as Set<unknown>, seen)
        : sameValues(a, b, nested, seen);
  if (!equal) seen.forgetFrom(size);
  return equal;
}

// Compares all but the values that are objects on both sides: undefined when there is a difference, otherwise the keys that are left to compare.
function keysOfNestedValues(a: object, b: object): PropertyKey[] | undefined {
  let keysA = comparedKeys(a);
  let keysB = comparedKeys(b);
  if (isTypedArray(a) && isTypedArray(b)) {
    if (!sameItems(a, b)) return undefined;
    keysA = keysA.slice(a.length);
    keysB = keysB.slice(b.length);
  } else if (hidesItsState(a) || hidesItsState(b) || (isBoxed(a) && !Object.is(a.valueOf(), b.valueOf()))) {
    return undefined;
  }

  const ra = a as Record<PropertyKey, unknown>;
  const rb = b as Record<PropertyKey, unknown>;
  keysA = keysA.filter((key) => ra[key] !== undefined);
  keysB = keysB.filter((key) => rb[key] !== undefined);
  if (keysA.length !== keysB.length) return undefined;
  const nested: PropertyKey[] = [];
  for (const key of keysA) {
    if (!Object.hasOwn(rb, key)) return undefined;
    const valueA = ra[key];
    const valueB = rb[key];
    if (Object.is(valueA, valueB)) continue;
    if (!isObject(valueA) || !isObject(valueB)) return undefined;
    nested.push(key);
  }
  return nested;
}

// A plain loop, as every callback between two levels brings a deeply nested value closer to a stack overflow, which ends the target on QuickJS.
function sameValues(a: object, b: object, keys: readonly PropertyKey[], seen: SeenPairs): boolean {
  for (const key of keys) {
    if (!deepEqual((a as Record<PropertyKey, unknown>)[key], (b as Record<PropertyKey, unknown>)[key], seen)) return false;
  }
  return true;
}

function sameEntries(a: Map<unknown, unknown>, b: Map<unknown, unknown>, seen: SeenPairs): boolean {
  if (a.size !== b.size) return false;
  const matched = new Set<unknown>();
  const unmatched: Array<[object, unknown]> = [];
  for (const [key, value] of a) {
    if (b.has(key) && deepEqual(value, b.get(key), seen)) matched.add(key);
    else if (isObject(key)) unmatched.push([key, value]);
    else return false;
  }
  if (unmatched.length === 0) return true;
  // Each entry of b can match only one of a.
  const remaining = [...b].filter(([key]) => !matched.has(key));
  for (const [key, value] of unmatched) {
    const index = remaining.findIndex(([otherKey, otherValue]) => deepEqual(key, otherKey, seen) && deepEqual(value, otherValue, seen));
    if (index === -1) return false;
    remaining.splice(index, 1);
  }
  return true;
}

function sameMembers(a: Set<unknown>, b: Set<unknown>, seen: SeenPairs): boolean {
  if (a.size !== b.size) return false;
  const unmatched: object[] = [];
  for (const value of a) {
    if (b.has(value)) continue;
    if (!isObject(value)) return false;
    unmatched.push(value);
  }
  if (unmatched.length === 0) return true;
  // Each member of b can match only one of a.
  const remaining = [...b].filter((value) => isObject(value) && !a.has(value));
  for (const value of unmatched) {
    const index = remaining.findIndex((other) => deepEqual(value, other, seen));
    if (index === -1) return false;
    remaining.splice(index, 1);
  }
  return true;
}

const sameArguments = (call: readonly unknown[], expected: readonly unknown[]): boolean =>
  call.length === expected.length && deepEqual(call, expected);

function assertIsNumber(value: unknown, label: string): asserts value is number {
  assert(typeof value === "number", `Expected ${label} to be a number`);
}

function partialMatch(actual: unknown, expected: unknown, seen?: SeenPairs): boolean {
  if (Object.is(actual, expected)) return true;
  if (!isObject(actual) || !isObject(expected)) return false;
  if (fridaRecord(expected) !== undefined) {
    const records = comparable(actual, expected);
    return records !== undefined && partialMatch(records[0], records[1], seen);
  }
  if (isTypedArray(expected)) return containsItemsOf(actual, expected, seen);
  if (isComparedAsAWhole(expected)) return deepEqual(actual, expected);
  if (expected instanceof Error && errorsDiffer(actual, expected)) return false;

  seen ??= new SeenPairs();
  if (seen.has(actual, expected)) return true;
  seen.add(actual, expected);
  // A pair that differs needn't be forgotten, as it ends the whole comparison.
  return containsProperties(actual, expected, seen);
}

function containsProperties(actual: object, expected: object, seen: SeenPairs): boolean {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    for (let i = 0; i < expected.length; i++) {
      if (!partialMatch(actual[i], expected[i], seen)) return false;
    }
    return true;
  }

  return containsValues(actual, expected, comparedKeys(expected), seen);
}

function containsValues(actual: object, expected: object, keys: readonly PropertyKey[], seen?: SeenPairs): boolean {
  const ra = actual as Record<PropertyKey, unknown>;
  const re = expected as Record<PropertyKey, unknown>;
  for (const key of keys) {
    if (!hasProperty(ra, key) || !partialMatch(ra[key], re[key], seen)) return false;
  }
  return true;
}

// Classes, and Frida's objects on QuickJS, have their properties as getters of the prototype. What every object has doesn't count.
function hasProperty(object: object, key: PropertyKey): boolean {
  if (!(key in object)) return false;
  if (!(key in Object.prototype)) return true;
  for (let holder: object | null = object; holder !== null && holder !== Object.prototype; holder = Object.getPrototypeOf(holder)) {
    if (Object.hasOwn(holder, key)) return true;
  }
  return false;
}

// The type of the actual array doesn't matter, as in Jest.
function containsItemsOf(actual: object, expected: Uint8Array, seen?: SeenPairs): boolean {
  if (!Array.isArray(actual) && !isTypedArray(actual)) return false;
  return sameItems(expected, actual) && containsValues(actual, expected, comparedKeys(expected).slice(expected.length), seen);
}

function parseKeyPath(keyPath: KeyPath): Array<string | number> {
  if (Array.isArray(keyPath)) return [...keyPath];
  return (keyPath as string).split(".");
}

function resolvePath(obj: unknown, path: readonly (string | number)[]): { found: boolean; value: unknown } {
  let current = obj;
  for (const key of path) {
    if (!isObject(current) && typeof current !== "function" && typeof current !== "string") return { found: false, value: undefined };
    const container = Object(current) as Record<string | number, unknown>;
    if (!(key in container)) return { found: false, value: undefined };
    current = container[key];
  }
  return { found: true, value: current };
}

// Clone RegExp so stateful /g or /y lastIndex doesn't affect repeated checks.
const matchesPattern = (text: string, pattern: RegExp): boolean => new RegExp(pattern.source, pattern.flags).test(text);

export function matchesThrown(caught: unknown, errorMatch: ErrorMatch): boolean {
  if (typeof errorMatch === "string") {
    const message = caught instanceof Error ? caught.message : String(caught);
    return message.includes(errorMatch);
  }
  if (errorMatch instanceof RegExp) {
    const message = caught instanceof Error ? caught.message : String(caught);
    return matchesPattern(message, errorMatch);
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

interface Helpers {
  check(condition: boolean, message: () => string): void;
  compare(condition: boolean, message: () => string, comparison?: () => Comparison): void;
  phrase: string;
}

function createHelpers(negated: boolean): Helpers {
  return {
    // Messages are built only on failure: formatting a value can be slow or hit a hostile Proxy or getter.
    check: (condition, message) => {
      if (negated ? condition : !condition) throw new AssertionError(message());
    },
    compare: (condition, message, comparison) => {
      if (negated ? condition : !condition) throw new AssertionError(message(), negated ? undefined : comparison?.());
    },
    phrase: negated ? "not to" : "to",
  };
}

const HELPERS = createHelpers(false);
const NEGATED_HELPERS = createHelpers(true);

// Deep comparisons read properties and prototypes, which a revoked Proxy or a getter can make throw.
function compute<R>(matcher: string, test: () => R): R {
  try {
    return test();
  } catch (error) {
    throw new AssertionError(`${matcher}() could not compare the values: ${describeThrown(error)}`);
  }
}

const MATCHERS: { [K in keyof Assertions<any>]: (actual: any, helpers: Helpers) => Assertions<any>[K] } = {
  toBe:
    (actual, { compare, phrase }) =>
    (expected) =>
      compare(
        Object.is(actual, expected),
        () => `Expected ${formatValue(actual)} ${phrase} be ${formatValue(expected)}`,
        () => ({ matcher: "toBe", expected, actual }),
      ),

  toEqual:
    (actual, { compare, phrase }) =>
    (expected) =>
      compare(
        compute("toEqual", () => deepEqual(actual, expected)),
        () => `Expected ${looseValue(actual)} ${phrase} equal ${looseValue(expected)}`,
        () => ({ matcher: "toEqual", expected, actual, ignoresUndefinedProperties: true }),
      ),

  toBeTruthy:
    (actual, { check, phrase }) =>
    () =>
      check(Boolean(actual), () => `Expected ${formatValue(actual)} ${phrase} be truthy`),
  toBeFalsy:
    (actual, { check, phrase }) =>
    () =>
      check(!actual, () => `Expected ${formatValue(actual)} ${phrase} be falsy`),
  toBeNull:
    (actual, { check, phrase }) =>
    () =>
      check(actual === null, () => `Expected ${formatValue(actual)} ${phrase} be null`),
  toBeDefined:
    (actual, { check, phrase }) =>
    () =>
      check(actual !== undefined, () => `Expected ${formatValue(actual)} ${phrase} be defined`),
  toBeUndefined:
    (actual, { check, phrase }) =>
    () =>
      check(actual === undefined, () => `Expected ${formatValue(actual)} ${phrase} be undefined`),
  toBeNaN:
    (actual, { check, phrase }) =>
    () =>
      check(typeof actual === "number" && Number.isNaN(actual), () => `Expected ${formatValue(actual)} ${phrase} be NaN`),

  toBeGreaterThan:
    (actual, { check, phrase }) =>
    (expected) => {
      assertIsNumber(actual, "actual");
      assertIsNumber(expected, "expected");
      check(actual > expected, () => `Expected ${actual} ${phrase} be greater than ${expected}`);
    },

  toBeGreaterThanOrEqual:
    (actual, { check, phrase }) =>
    (expected) => {
      assertIsNumber(actual, "actual");
      assertIsNumber(expected, "expected");
      check(actual >= expected, () => `Expected ${actual} ${phrase} be greater than or equal to ${expected}`);
    },

  toBeLessThan:
    (actual, { check, phrase }) =>
    (expected) => {
      assertIsNumber(actual, "actual");
      assertIsNumber(expected, "expected");
      check(actual < expected, () => `Expected ${actual} ${phrase} be less than ${expected}`);
    },

  toBeLessThanOrEqual:
    (actual, { check, phrase }) =>
    (expected) => {
      assertIsNumber(actual, "actual");
      assertIsNumber(expected, "expected");
      check(actual <= expected, () => `Expected ${actual} ${phrase} be less than or equal to ${expected}`);
    },

  toBeCloseTo:
    (actual, { check, phrase }) =>
    (expected, numDigits = 2) => {
      assertIsNumber(actual, "actual");
      assertIsNumber(expected, "expected");
      // Infinity - Infinity is NaN.
      const pass = actual === expected || Math.abs(expected - actual) < Math.pow(10, -numDigits) / 2;
      check(pass, () => `Expected ${actual} ${phrase} be close to ${expected} (within ${numDigits} digit(s))`);
    },

  toBeInstanceOf:
    (actual, { check, phrase }) =>
    (expected) => {
      assert(typeof expected === "function", "Expected a constructor");
      check(actual instanceof expected, () => `Expected ${describeCaught(actual)} ${phrase} be an instance of ${expected.name}`);
    },

  toHaveLength:
    (actual, { check, phrase }) =>
    (expected) => {
      const length = (actual as { length?: unknown } | null | undefined)?.length;
      assertIsNumber(length, "actual.length");
      check(length === expected, () => `Expected ${describeCaught(actual)} ${phrase} have length ${formatValue(expected)} but got ${length}`);
    },

  toMatch:
    (actual, { compare, phrase }) =>
    (expected) => {
      assert(typeof expected === "string" || expected instanceof RegExp, "Expected a string or RegExp to match against");
      if (typeof actual !== "string") throw new AssertionError(`toMatch() expects a string but received ${describeCaught(actual)}`);
      const text = actual as string;
      const matches = typeof expected === "string" ? text.includes(expected) : matchesPattern(text, expected);
      compare(
        matches,
        () => `Expected ${formatValue(text)} ${phrase} match ${typeof expected === "string" ? formatValue(expected) : String(expected)}`,
        () => ({ matcher: "toMatch", expected, actual }),
      );
    },

  toHaveProperty:
    (actual, { compare, phrase }) =>
    (keyPath, ...valueArgs) => {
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

  toMatchObject:
    (actual, { compare, phrase }) =>
    (expected) => {
      assert(typeof actual === "object" && actual !== null, "Expected an object or array");
      compare(
        compute("toMatchObject", () => partialMatch(actual, expected)),
        () => `Expected ${formatValue(actual)} ${phrase} match object ${formatValue(expected)}`,
        () => ({ matcher: "toMatchObject", expected, actual }),
      );
    },

  toContain:
    (actual, { check, phrase }) =>
    (expected) => {
      assert(typeof actual === "string" || Array.isArray(actual) || actual instanceof Set, "Expected an array, Set, or string");
      const contains =
        typeof actual === "string"
          ? actual.includes(expected as string)
          : actual instanceof Set
            ? actual.has(expected)
            : (actual as readonly unknown[]).includes(expected);
      check(contains, () => `Expected ${formatValue(actual)} ${phrase} contain ${formatValue(expected)}`);
    },

  toContainEqual:
    (actual, { check, phrase }) =>
    (expected) => {
      assert(Array.isArray(actual) || actual instanceof Set, "Expected an array or Set");
      const items = actual instanceof Set ? [...actual] : (actual as readonly unknown[]);
      const contains = compute("toContainEqual", () => items.some((item) => deepEqual(item, expected)));
      check(contains, () => `Expected ${looseValue(actual)} ${phrase} contain an item equal to ${looseValue(expected)}`);
    },

  toThrow:
    (actual, { check, phrase }) =>
    (errorMatch) => {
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

  toHaveBeenCalled:
    (actual, { check, phrase }) =>
    () => {
      assert(isMock(actual), "Expected a mock function created with fn() or spyOn()");
      check((actual as Mock).mock.calls.length > 0, () => `Expected mock ${phrase} have been called`);
    },

  toHaveBeenCalledTimes:
    (actual, { check, phrase }) =>
    (expected: number) => {
      assert(isMock(actual), "Expected a mock function created with fn() or spyOn()");
      const count = (actual as Mock).mock.calls.length;
      check(count === expected, () => `Expected mock ${phrase} have been called ${expected} time(s) but it was called ${count} time(s)`);
    },

  toHaveBeenCalledWith:
    (actual, { compare, phrase }) =>
    (...expected: unknown[]) => {
      assert(isMock(actual), "Expected a mock function created with fn() or spyOn()");
      const calls = (actual as Mock).mock.calls;
      const match = compute("toHaveBeenCalledWith", () => calls.some((args) => sameArguments(args, expected)));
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

  toHaveBeenLastCalledWith:
    (actual, { compare, phrase }) =>
    (...expected: unknown[]) => {
      assert(isMock(actual), "Expected a mock function created with fn() or spyOn()");
      const calls = (actual as Mock).mock.calls;
      const last = calls[calls.length - 1];
      const match = calls.length > 0 && compute("toHaveBeenLastCalledWith", () => sameArguments(last!, expected));
      compare(
        match,
        () =>
          `Expected mock ${phrase} have last been called with ${looseValue(expected)} but got ${calls.length > 0 ? looseValue(last) : "no calls"}`,
        calls.length > 0 ? () => ({ matcher: "toHaveBeenLastCalledWith", expected, actual: last, ignoresUndefinedProperties: true }) : undefined,
      );
    },

  toHaveBeenNthCalledWith:
    (actual, { compare, phrase }) =>
    (n: number, ...expected: unknown[]) => {
      assert(isMock(actual), "Expected a mock function created with fn() or spyOn()");
      assert(Number.isInteger(n) && n >= 1, "Expected the call index to be a positive integer");
      const calls = (actual as Mock).mock.calls;
      const call = calls[n - 1];
      const match = call !== undefined && compute("toHaveBeenNthCalledWith", () => sameArguments(call, expected));
      compare(
        match,
        () =>
          `Expected mock ${phrase} have been called on call ${n} with ${looseValue(expected)} but got ${call !== undefined ? looseValue(call) : "no such call"}`,
        call !== undefined ? () => ({ matcher: "toHaveBeenNthCalledWith", expected, actual: call, ignoresUndefinedProperties: true }) : undefined,
      );
    },
};

// Creates a matcher when it is read: a test can call expect() many thousand times, and uses one matcher each time.
export class Expectation {
  constructor(
    readonly actual: unknown,
    readonly negated: boolean,
  ) {}
}

for (const name of Object.keys(MATCHERS) as (keyof typeof MATCHERS)[]) {
  Object.defineProperty(Expectation.prototype, name, {
    get(this: Expectation) {
      return MATCHERS[name](this.actual, this.negated ? NEGATED_HELPERS : HELPERS);
    },
  });
}

export function createMatcher<T>(actual: T, negated = false): Assertions<T> {
  return new Expectation(actual, negated) as unknown as Assertions<T>;
}
