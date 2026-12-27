import type { SourceLocation } from "frida-test/protocol.js";
import { safely } from "./format.js";

// With or without the name of a function before it. The path can have spaces.
const STACK_FRAME = /^at (?:.*? \()?(.+):(\d+):(\d+)\)?$/;
const LINE_ABOVE_FRAMES = /^(?!\s*at )[^\n]*\n/;
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

// The 10 frames that V8 records by default can all be in helpers.
const RECORDED_FRAMES = 100;

export interface CallSite {
  // Only the frames.
  readonly stack: string | undefined;
  readonly location: SourceLocation | undefined;
}

// GumJS on V8 exposes Error.stack as a boxed String object; unwrap via prototype in case toString was overridden.
export function stackText(stack: unknown): string | undefined {
  if (typeof stack === "string") return stack;
  return safely(() => (stack instanceof String ? String.prototype.valueOf.call(stack) : undefined));
}

export function callSite(): CallSite {
  const settings = Error as { stackTraceLimit?: number };
  const limit = settings.stackTraceLimit;
  if (limit !== undefined) settings.stackTraceLimit = RECORDED_FRAMES;
  const stack = stackText(new Error().stack)?.replace(LINE_ABOVE_FRAMES, "");
  if (limit !== undefined) settings.stackTraceLimit = limit;
  return { stack, location: testFileLocation(stack) };
}

// Source maps percent-encode some characters of a path, e.g. umlauts.
const decodedPath = (file: string): string => safely(() => decodeURIComponent(file)) ?? file;

// Innermost *.test.* frame so helpers in non-test files report the test's call site.
function testFileLocation(stack: string | undefined): SourceLocation | undefined {
  for (const frame of stack?.split("\n") ?? []) {
    const match = STACK_FRAME.exec(frame.trim());
    if (match !== null && TEST_FILE.test(match[1])) {
      return { file: decodedPath(match[1]), line: Number(match[2]), column: Number(match[3]) };
    }
  }
  return undefined;
}
