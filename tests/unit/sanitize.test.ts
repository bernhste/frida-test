import { describe, expect, it } from "@jest/globals";
import { escapeControlChars, escapeControlCharsDeep } from "../../src/host/sanitize.js";

describe("escapeControlChars", () => {
  it("escapes terminal escape sequences, so none reach the terminal", () => {
    expect(escapeControlChars("\u001b[2J\u001b]0;title\u0007")).toBe("\\u001b[2J\\u001b]0;title\\u0007");
    expect(escapeControlChars("\u009b31m")).toBe("\\u009b31m");
  });

  it("escapes a carriage return, DEL and NUL, but keeps tabs, line feeds and \\r\\n line endings", () => {
    expect(escapeControlChars("a\tb\nc\r\nd\re\u007f\u0000")).toBe("a\tb\nc\nd\\u000de\\u007f\\u0000");
  });

  it("escapes bidirectional overrides", () => {
    expect(escapeControlChars("a\u202eb\u2066c")).toBe("a\\u202eb\\u2066c");
  });

  it("keeps other text, emoji and non-Latin scripts included, and is idempotent", () => {
    const text = "✅ Ünïcödé 日本語 \\u001b";
    expect(escapeControlChars(text)).toBe(text);
    const escaped = escapeControlChars("\u001b[0m");
    expect(escapeControlChars(escaped)).toBe(escaped);
  });
});

describe("escapeControlCharsDeep", () => {
  it("escapes every string in a value, keys included, and keeps the rest", () => {
    expect(escapeControlCharsDeep({ "k\u001b": ["\u001b", 1, null, { n: true }] })).toEqual({ "k\\u001b": ["\\u001b", 1, null, { n: true }] });
  });
});
