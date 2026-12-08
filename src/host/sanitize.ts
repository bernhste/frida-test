/**
 * Text from the agent (test names, error messages and stacks, `console.*` output) and from the target is not trusted:
 * a test file can put terminal escape sequences in it that, printed as they are, rewrite what the terminal shows (a fake
 * PASS, cleared output), set the window title or write to the clipboard (OSC 52). Such text is escaped before the host
 * keeps or prints it.
 *
 * Escaped: the C0 control characters except tab and line feed (so ESC, BEL and carriage return), DEL, the C1 control
 * characters, and the Unicode bidirectional overrides and isolates, which can make text read differently than it is.
 * Each becomes a visible `\uXXXX`. A `\r\n` line ending becomes `\n`. The result contains none of these characters, so
 * escaping it again changes nothing.
 */
const UNSAFE_CHARACTERS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

export function escapeControlChars(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(UNSAFE_CHARACTERS, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** `value` with every string in it, keys included, escaped by `escapeControlChars`; other values are kept. */
export function escapeControlCharsDeep<T>(value: T): T {
  if (typeof value === "string") return escapeControlChars(value) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => escapeControlCharsDeep(item)) as T;
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [escapeControlChars(key), escapeControlCharsDeep(item)])) as T;
  }
  return value;
}
