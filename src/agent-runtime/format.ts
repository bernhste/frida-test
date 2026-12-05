// Formats values for assertion failures, one property or item per line with sorted keys, so the host can show a
// line diff of expected and actual. Unlike JSON.stringify it keeps undefined, NaN, -0, Map, Set, binary data and
// Frida's own types (NativePointer, Int64, UInt64, Java/ObjC wrappers) recognisable.

const MAX_DEPTH = 8;
const MAX_ITEMS = 100;
const MAX_BYTES = 64;
const INDENT = "  ";
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

export interface FormatOptions {
  /**
   * Leave out the properties of objects whose value is undefined, for matchers that ignore them (toEqual), so a diff
   * shows only the differences that made the assertion fail. Array items and Map values are kept.
   */
  omitUndefinedProperties?: boolean;
}

export function formatValue(value: unknown, options: FormatOptions = {}): string {
  return format(value, "", [], 0, options);
}

function format(value: unknown, indent: string, seen: object[], depth: number, options: FormatOptions): string {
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
      return isMockLike(value) ? "[Mock]" : `[Function${value.name ? ` ${value.name}` : ""}]`;
  }
  if (value === null) return "null";

  const obj = value as object;
  const frida = formatFridaValue(obj);
  if (frida !== undefined) return frida;
  const fridaFields = fridaRecord(obj);
  if (fridaFields !== undefined) return `${fridaFields.type} ${format(fridaFields.fields, indent, seen, depth, options)}`;
  if (obj instanceof Date) return Number.isNaN(obj.getTime()) ? "Date(Invalid)" : `Date(${obj.toISOString()})`;
  if (obj instanceof RegExp) return obj.toString();
  if (obj instanceof Error) return `[${obj.name}: ${obj.message}]`;
  if (obj instanceof ArrayBuffer) return `ArrayBuffer ${formatBytes(new Uint8Array(obj))}`;
  if (obj instanceof DataView) return `DataView ${formatBytes(new Uint8Array(obj.buffer, obj.byteOffset, obj.byteLength))}`;
  if (ArrayBuffer.isView(obj)) {
    return `${obj.constructor.name} [${Array.from(obj as unknown as ArrayLike<number | bigint>, (n) => (typeof n === "bigint" ? `${n}n` : String(n))).join(", ")}]`;
  }

  if (seen.includes(obj)) return "[Circular]";
  if (depth >= MAX_DEPTH) return Array.isArray(obj) ? "[Array]" : `[${constructorName(obj) ?? "Object"}]`;
  const nextSeen = [...seen, obj];
  const inner = indent + INDENT;
  const nested = (v: unknown): string => format(v, inner, nextSeen, depth + 1, options);

  if (Array.isArray(obj)) {
    return block("[", "]", "", limit(obj.map(nested), obj.length), indent);
  }
  if (obj instanceof Map) {
    const entries = [...obj].slice(0, MAX_ITEMS).map(([k, v]) => `${nested(k)} => ${nested(v)}`);
    return block("Map {", "}", "Map {}", limit(entries, obj.size), indent);
  }
  if (obj instanceof Set) {
    return block("Set {", "}", "Set {}", limit([...obj].slice(0, MAX_ITEMS).map(nested), obj.size), indent);
  }

  const name = constructorName(obj);
  const prefix = name === undefined || name === "Object" ? "" : `${name} `;
  const record = obj as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((key) => !options.omitUndefinedProperties || record[key] !== undefined)
    .sort();
  const entries = keys.slice(0, MAX_ITEMS).map((key) => `${IDENTIFIER.test(key) ? key : JSON.stringify(key)}: ${nested(record[key])}`);
  return block(`${prefix}{`, "}", `${prefix}{}`, limit(entries, keys.length), indent);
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
  const proto = Object.getPrototypeOf(obj) as { constructor?: { name?: unknown } } | null;
  if (proto === null) return undefined;
  const name = proto.constructor?.name;
  return typeof name === "string" && name !== "" ? name : undefined;
}

function isMockLike(value: object): boolean {
  return "mock" in value && typeof (value as { mock?: unknown }).mock === "object";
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
