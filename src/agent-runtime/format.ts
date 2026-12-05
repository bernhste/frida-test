// Formats values for assertion failures, one property or item per line with sorted keys, so the host can show a
// line diff of expected and actual. Unlike JSON.stringify it keeps undefined, NaN, -0, Map, Set, binary data and
// Frida's own types (NativePointer, Int64, UInt64, Java/ObjC wrappers) recognisable.

const MAX_DEPTH = 8;
const MAX_ITEMS = 100;
const MAX_BYTES = 64;
const INDENT = "  ";
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

export function formatValue(value: unknown): string {
  return format(value, "", [], 0);
}

function format(value: unknown, indent: string, seen: object[], depth: number): string {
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
  if (obj instanceof Date) return Number.isNaN(obj.getTime()) ? "Date(Invalid)" : `Date(${obj.toISOString()})`;
  if (obj instanceof RegExp) return obj.toString();
  if (obj instanceof Error) return `[${obj.name}: ${obj.message}]`;
  if (obj instanceof ArrayBuffer) return `ArrayBuffer ${formatBytes(new Uint8Array(obj))}`;
  if (ArrayBuffer.isView(obj) && !(obj instanceof DataView)) {
    return `${obj.constructor.name} [${Array.from(obj as unknown as ArrayLike<number | bigint>, (n) => (typeof n === "bigint" ? `${n}n` : String(n))).join(", ")}]`;
  }

  if (seen.includes(obj)) return "[Circular]";
  if (depth >= MAX_DEPTH) return Array.isArray(obj) ? "[Array]" : `[${constructorName(obj) ?? "Object"}]`;
  const nextSeen = [...seen, obj];
  const inner = indent + INDENT;
  const nested = (v: unknown): string => format(v, inner, nextSeen, depth + 1);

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
  const keys = Object.keys(obj).sort();
  const record = obj as Record<string, unknown>;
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

/** Frida's value types, recognised only when the runtime defines them. */
function formatFridaValue(obj: object): string | undefined {
  const g = globalThis as Record<string, unknown>;
  const isInstance = (name: string): boolean =>
    typeof g[name] === "function" && obj instanceof (g[name] as abstract new (...args: never[]) => unknown);
  if (isInstance("NativePointer")) return `ptr("${obj.toString()}")`;
  if (isInstance("Int64")) return `int64("${obj.toString()}")`;
  if (isInstance("UInt64")) return `uint64("${obj.toString()}")`;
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
