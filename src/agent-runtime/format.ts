const MAX_DEPTH = 8;
const MAX_ITEMS = 100;
const MAX_BYTES = 64;
// Bounds total work across shared non-circular references (otherwise up to MAX_ITEMS ^ MAX_DEPTH).
const MAX_VALUES = 5000;
const INDENT = "  ";
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

export interface FormatOptions {
  omitUndefinedProperties?: boolean;
}

interface Context {
  options: FormatOptions;
  budget: number;
}

export function formatValue(value: unknown, options: FormatOptions = {}): string {
  try {
    return format(value, "", [], 0, { options, budget: MAX_VALUES });
  } catch (error) {
    return `[Unformattable: ${describeThrown(error)}]`;
  }
}

function format(value: unknown, indent: string, seen: object[], depth: number, context: Context): string {
  if (context.budget <= 0) return "…";
  context.budget--;
  switch (typeof value) {
    case "undefined":
      return "undefined";
    case "boolean":
      return String(value);
    case "number":
      return Object.is(value, -0) ? "-0" : String(value);
    case "bigint":
      return `${value}n`;
    case "string":
      return JSON.stringify(value);
    case "symbol":
      return value.toString();
    case "function":
      return isMockLike(value) ? "[Mock]" : `[Function${typeof safely(() => value.name) === "string" && value.name ? ` ${value.name}` : ""}]`;
  }
  if (value === null) return "null";

  const obj = value as object;
  try {
    return formatObject(obj, indent, seen, depth, context);
  } catch (error) {
    return `${constructorName(obj) ?? "Object"} <cannot be formatted: ${thrownMessage(error)}>`;
  }
}

function formatObject(obj: object, indent: string, seen: object[], depth: number, context: Context): string {
  const frida = formatFridaValue(obj);
  if (frida !== undefined) return frida;
  const fridaFields = fridaRecord(obj);
  if (fridaFields !== undefined) return `${fridaFields.type} ${format(fridaFields.fields, indent, seen, depth, context)}`;
  if (obj instanceof Date) return Number.isNaN(obj.getTime()) ? "Date(Invalid)" : `Date(${obj.toISOString()})`;
  if (obj instanceof RegExp) return obj.toString();
  if (obj instanceof Error) return `[${read(() => obj.name)}: ${read(() => obj.message)}]`;
  if (obj instanceof ArrayBuffer) return `ArrayBuffer ${formatBytes(new Uint8Array(obj))}`;
  if (obj instanceof DataView) return `DataView ${formatBytes(new Uint8Array(obj.buffer, obj.byteOffset, obj.byteLength))}`;
  if (ArrayBuffer.isView(obj)) {
    const items = obj as unknown as ArrayLike<number | bigint>;
    const shown = Array.from({ length: Math.min(items.length, MAX_ITEMS) }, (_, i) =>
      typeof items[i] === "bigint" ? `${items[i]}n` : String(items[i]),
    );
    return `${constructorName(obj) ?? "TypedArray"} [${limit(shown, items.length).join(", ")}]`;
  }

  if (seen.includes(obj)) return "[Circular]";
  if (depth >= MAX_DEPTH) return Array.isArray(obj) ? "[Array]" : `[${constructorName(obj) ?? "Object"}]`;
  const nextSeen = [...seen, obj];
  const inner = indent + INDENT;
  const nested = (v: unknown): string => format(v, inner, nextSeen, depth + 1, context);
  const nestedRead = (get: () => unknown): string => {
    let item: unknown;
    try {
      item = get();
    } catch (error) {
      return `[Threw: ${describeThrown(error)}]`;
    }
    return nested(item);
  };

  if (Array.isArray(obj)) {
    return block("[", "]", "", limit(obj.slice(0, MAX_ITEMS).map(nested), obj.length), indent);
  }
  if (obj instanceof Map) {
    const entries = firstItems(obj).map(([k, v]) => `${nested(k)} => ${nested(v)}`);
    return block("Map {", "}", "Map {}", limit(entries, obj.size), indent);
  }
  if (obj instanceof Set) {
    return block("Set {", "}", "Set {}", limit(firstItems(obj).map(nested), obj.size), indent);
  }

  const name = constructorName(obj);
  const prefix = name === undefined || name === "Object" ? "" : `${name} `;
  const record = obj as Record<PropertyKey, unknown>;
  const keys = Object.keys(obj)
    .filter((key) => !context.options.omitUndefinedProperties || safely(() => record[key]) !== undefined)
    .sort();
  const symbols = enumerableSymbols(obj).filter((key) => !context.options.omitUndefinedProperties || safely(() => record[key]) !== undefined);
  const entries = [...keys, ...symbols].slice(0, MAX_ITEMS).map((key) => `${keyLabel(key)}: ${nestedRead(() => record[key])}`);
  return block(`${prefix}{`, "}", `${prefix}{}`, limit(entries, keys.length + symbols.length), indent);
}

export const enumerableSymbols = (obj: object): symbol[] =>
  Object.getOwnPropertySymbols(obj).filter((symbol) => Object.getOwnPropertyDescriptor(obj, symbol)?.enumerable);

function keyLabel(key: string | symbol): string {
  if (typeof key === "symbol") return `[${key.toString()}]`;
  return IDENTIFIER.test(key) ? key : JSON.stringify(key);
}

function firstItems<T>(iterable: Iterable<T>): T[] {
  const items: T[] = [];
  for (const item of iterable) {
    if (items.length === MAX_ITEMS) break;
    items.push(item);
  }
  return items;
}

function read(get: () => unknown): string {
  try {
    return String(get());
  } catch (error) {
    return `[Threw: ${describeThrown(error)}]`;
  }
}

function thrownMessage(error: unknown): string {
  return safely(() => (error instanceof Error ? error.message : String(error))) ?? describeThrown(error);
}

export function describeThrown(error: unknown): string {
  return (
    safely(() => (error instanceof Error ? `${error.name}: ${error.message}` : String(error))) ??
    safely(() => Object.prototype.toString.call(error)) ??
    "an unreadable value"
  );
}

function block(open: string, close: string, empty: string, items: string[], indent: string): string {
  if (items.length === 0) return empty || `${open}${close}`;
  const inner = indent + INDENT;
  return `${open}\n${items.map((item) => `${inner}${item},`).join("\n")}\n${indent}${close}`;
}

function limit(items: string[], total: number): string[] {
  const shown = items.slice(0, MAX_ITEMS);
  return total > shown.length ? [...shown, `… ${total - shown.length} more`] : shown;
}

function formatBytes(bytes: Uint8Array): string {
  const shown = Array.from(bytes.subarray(0, MAX_BYTES), (b) => b.toString(16).padStart(2, "0")).join(" ");
  const more = bytes.length > MAX_BYTES ? ` … ${bytes.length - MAX_BYTES} more` : "";
  return `[${shown}${more}]`;
}

function constructorName(obj: object): string | undefined {
  const name = safely(() => (Object.getPrototypeOf(obj) as { constructor?: { name?: unknown } } | null)?.constructor?.name);
  return typeof name === "string" && name !== "" ? name : undefined;
}

function isMockLike(value: object): boolean {
  return safely(() => "mock" in value && typeof (value as { mock?: unknown }).mock === "object") === true;
}

const FRIDA_VALUE_TYPES = ["NativePointer", "Int64", "UInt64"] as const;
export type FridaValueType = (typeof FRIDA_VALUE_TYPES)[number];

// Looked up on globalThis so unit tests can import this module on Node without Gum globals.
export function fridaValueType(obj: object): FridaValueType | undefined {
  const g = globalThis as Record<string, unknown>;
  return FRIDA_VALUE_TYPES.find((name) => typeof g[name] === "function" && obj instanceof (g[name] as abstract new (...args: never[]) => unknown));
}

const FRIDA_VALUE_FORMAT: Record<FridaValueType, string> = { NativePointer: "ptr", Int64: "int64", UInt64: "uint64" };

// QuickJS exposes the fields of these classes as prototype getters rather than own properties.
const FRIDA_RECORD_FIELDS = {
  Module: ["name", "base", "size", "path", "version"],
  DebugSymbol: ["address", "name", "moduleName", "fileName", "lineNumber", "column"],
  Instruction: ["address", "next", "size", "mnemonic", "opStr", "operands", "regsAccessed", "regsRead", "regsWritten", "groups"],
} as const;

const isNativeFunction = (value: unknown): boolean =>
  typeof value === "function" && Function.prototype.toString.call(value).includes("[native code]");

// Unlike for a class of the project, all functions of the prototype are native.
export function isNativePrototype(prototype: object): boolean {
  if (Object.hasOwn(prototype, "constructor")) return isNativeFunction((prototype as { constructor: unknown }).constructor);
  const functions = Object.getOwnPropertyNames(prototype)
    .map((name) => Object.getOwnPropertyDescriptor(prototype, name)!)
    .map((descriptor): unknown => descriptor.get ?? descriptor.value)
    .filter((value) => typeof value === "function");
  return functions.length > 0 && functions.every(isNativeFunction);
}

// The registers of a CPU context, which QuickJS exposes as getters of a prototype whose class has no name. On V8 they are keys.
function cpuRegisters(obj: object): string[] {
  const prototype = Object.getPrototypeOf(obj) as object | null;
  if (prototype === null || prototype === Object.prototype) return [];
  const isRegister = (name: string): boolean => isNativeFunction(Object.getOwnPropertyDescriptor(prototype, name)?.get);
  if (!isRegister("pc") || !isRegister("sp") || Object.keys(obj).length > 0) return [];
  return Object.getOwnPropertyNames(prototype).filter(isRegister);
}

const pickFields = (obj: object, names: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(names.map((name) => [name, (obj as Record<string, unknown>)[name]]));

export function fridaRecord(obj: object): { type: string; fields: Record<string, unknown> } | undefined {
  const g = globalThis as Record<string, unknown>;
  for (const [type, names] of Object.entries(FRIDA_RECORD_FIELDS)) {
    const ctor = g[type];
    if (typeof ctor !== "function" || !(obj instanceof (ctor as abstract new (...args: never[]) => unknown))) continue;
    const present = names.filter((name) => name in obj);
    return { type, fields: pickFields(obj, present) };
  }
  const registers = cpuRegisters(obj);
  return registers.length === 0 ? undefined : { type: "CpuContext", fields: pickFields(obj, registers) };
}

export type BridgeObjectKind = "java-object" | "java-class" | "objc";

// Detected by wrapper shape ($h is null on Java.use() class wrappers, non-null on instances).
export function bridgeObjectKind(obj: object): BridgeObjectKind | undefined {
  const wrapper = obj as Record<string, unknown>;
  if (typeof safely(() => wrapper.$className) !== "string") return undefined;
  if (typeof safely(() => wrapper.$isSameObject) === "function") return safely(() => wrapper.$h) == null ? "java-class" : "java-object";
  const handle = safely(() => wrapper.handle);
  const isPointer = typeof handle === "object" && handle !== null && fridaValueType(handle) === "NativePointer";
  if (isPointer && typeof safely(() => wrapper.$kind) === "string" && typeof safely(() => wrapper.equals) === "function") return "objc";
  return undefined;
}

function formatFridaValue(obj: object): string | undefined {
  const type = fridaValueType(obj);
  if (type !== undefined) return `${FRIDA_VALUE_FORMAT[type]}("${obj.toString()}")`;
  // Avoid enumerating bridge wrapper properties, which calls into the VM per field.
  const className = safely(() => (obj as { $className?: unknown }).$className);
  if (typeof className === "string") {
    const text = safely(() => obj.toString());
    return typeof text === "string" && text !== "" && text !== "[object Object]" ? `${className} ${JSON.stringify(text)}` : `[${className}]`;
  }
  return undefined;
}

export function safely<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}
