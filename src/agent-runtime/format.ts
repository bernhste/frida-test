// Formats values for assertion failures, one property or item per line with sorted keys, so the host can show a
// line diff of expected and actual. Unlike JSON.stringify it keeps undefined, NaN, -0, Map, Set, binary data and
// Frida's own types (NativePointer, Int64, UInt64, Java/ObjC wrappers) recognisable.

const MAX_DEPTH = 8;
const MAX_ITEMS = 100;
const MAX_BYTES = 64;
/**
 * How many values one formatValue() call formats in all. MAX_DEPTH and MAX_ITEMS bound one path and one level, but not
 * the whole: an object whose properties share one big object would otherwise be formatted MAX_ITEMS ^ MAX_DEPTH times.
 */
const MAX_VALUES = 5000;
const INDENT = "  ";
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

export interface FormatOptions {
  /**
   * Leave out the properties of objects whose value is undefined, for matchers that ignore them (toEqual), so a diff
   * shows only the differences that made the assertion fail. Array items and Map values are kept.
   */
  omitUndefinedProperties?: boolean;
}

interface Context {
  options: FormatOptions;
  /** Values left to format; see MAX_VALUES. */
  budget: number;
}

/**
 * `value` for an assertion message. Never throws: a getter or a Proxy trap that throws is shown as such, in place of
 * the value it should have given.
 */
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
  /** The item that `get` reads, formatted, or what it threw. */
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
    // Only the items shown are read: a long array costs no more than a short one.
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
  const record = obj as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((key) => !context.options.omitUndefinedProperties || safely(() => record[key]) !== undefined)
    .sort();
  const entries = keys.slice(0, MAX_ITEMS).map((key) => `${IDENTIFIER.test(key) ? key : JSON.stringify(key)}: ${nestedRead(() => record[key])}`);
  return block(`${prefix}{`, "}", `${prefix}{}`, limit(entries, keys.length), indent);
}

/** The first MAX_ITEMS items of `iterable`, without reading the rest. */
function firstItems<T>(iterable: Iterable<T>): T[] {
  const items: T[] = [];
  for (const item of iterable) {
    if (items.length === MAX_ITEMS) break;
    items.push(item);
  }
  return items;
}

/** What `get` returns as a string, or what it threw. */
function read(get: () => unknown): string {
  try {
    return String(get());
  } catch (error) {
    return `[Threw: ${describeThrown(error)}]`;
  }
}

/** A thrown value, as a string, also when reading its message throws in turn. */
function describeThrown(error: unknown): string {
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

/**
 * Which of Frida's value types `obj` is, if any (subclasses such as NativeFunction count as NativePointer). They hold
 * their value internally, without own enumerable keys. Recognised only when the runtime defines them: the agent runtime
 * declares Frida's globals itself rather than depending on them being there.
 */
export function fridaValueType(obj: object): FridaValueType | undefined {
  const g = globalThis as Record<string, unknown>;
  return FRIDA_VALUE_TYPES.find((name) => typeof g[name] === "function" && obj instanceof (g[name] as abstract new (...args: never[]) => unknown));
}

const FRIDA_VALUE_FORMAT: Record<FridaValueType, string> = { NativePointer: "ptr", Int64: "int64", UInt64: "uint64" };

/** Frida's data objects whose fields QuickJS exposes as getters on their prototype, and V8 as own properties. */
const FRIDA_RECORD_FIELDS = {
  Module: ["name", "base", "size", "path", "version"],
  DebugSymbol: ["address", "name", "moduleName", "fileName", "lineNumber", "column"],
} as const;

/**
 * A Module or DebugSymbol as a plain object of its fields, so it compares and prints alike in both runtimes: in QuickJS
 * it has no own keys. Fields the runtime does not define are left out.
 */
export function fridaRecord(obj: object): { type: string; fields: Record<string, unknown> } | undefined {
  const g = globalThis as Record<string, unknown>;
  for (const [type, names] of Object.entries(FRIDA_RECORD_FIELDS)) {
    const ctor = g[type];
    if (typeof ctor !== "function" || !(obj instanceof (ctor as abstract new (...args: never[]) => unknown))) continue;
    const record = obj as Record<string, unknown>;
    const fields: Record<string, unknown> = {};
    for (const name of names) if (name in obj) fields[name] = record[name];
    return { type, fields };
  }
  return undefined;
}

/**
 * The kind of a frida-java-bridge or frida-objc-bridge wrapper, recognised by shape since the agent runtime does not
 * depend on the bridges: a Java object (`$h`, `$isSameObject()`), a Java class (`Java.use()`, whose `$h` is null), or
 * an ObjC object or class (`handle`, `$kind`, `equals()`). Each stands for a live object in the VM.
 */
export type BridgeObjectKind = "java-object" | "java-class" | "objc";

export function bridgeObjectKind(obj: object): BridgeObjectKind | undefined {
  const wrapper = obj as Record<string, unknown>;
  if (typeof safely(() => wrapper.$className) !== "string") return undefined;
  if (typeof safely(() => wrapper.$isSameObject) === "function") return safely(() => wrapper.$h) == null ? "java-class" : "java-object";
  const handle = safely(() => wrapper.handle);
  const isPointer = typeof handle === "object" && handle !== null && fridaValueType(handle) === "NativePointer";
  if (isPointer && typeof safely(() => wrapper.$kind) === "string" && typeof safely(() => wrapper.equals) === "function") return "objc";
  return undefined;
}

/** Frida's value types, and Java and ObjC wrappers. */
function formatFridaValue(obj: object): string | undefined {
  const type = fridaValueType(obj);
  if (type !== undefined) return `${FRIDA_VALUE_FORMAT[type]}("${obj.toString()}")`;
  // Java and ObjC wrappers: printing their fields would call into the VM for every property; their class name and
  // toString() / description identify them.
  const className = safely(() => (obj as { $className?: unknown }).$className);
  if (typeof className === "string") {
    const text = safely(() => obj.toString());
    return typeof text === "string" && text !== "" && text !== "[object Object]" ? `${className} ${JSON.stringify(text)}` : `[${className}]`;
  }
  return undefined;
}

function safely<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}
