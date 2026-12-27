// Escape C0/C1 controls (except \t and \n), DEL, and Unicode bidi overrides so untrusted target/agent text
// cannot inject terminal sequences (e.g. fake PASS lines or OSC 52 clipboard writes) or spoof text direction.
// With the u flag, the surrogates only match unpaired ones, which JSON parsers such as jq reject.
const UNSAFE_CHARACTERS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/gu;

// Bold and the foreground colours of frida-compile, none of which can hide text.
const COLOR_SEQUENCE = /(\u001b\[(?:1|22|3[136]|39|9[0234])m)/;

export function escapeControlChars(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(UNSAFE_CHARACTERS, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

export function escapeControlCharsExceptColors(text: string): string {
  return text
    .split(COLOR_SEQUENCE)
    .map((part) => (COLOR_SEQUENCE.test(part) ? part : escapeControlChars(part)))
    .join("");
}

export function escapeControlCharsDeep<T>(value: T): T {
  if (typeof value === "string") return escapeControlChars(value) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => escapeControlCharsDeep(item)) as T;
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [escapeControlChars(key), escapeControlCharsDeep(item)])) as T;
  }
  return value;
}
