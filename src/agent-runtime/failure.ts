import type { FailureReason, TestError } from "frida-test/protocol.js";
import { stackText } from "./callSite.js";
import { describeThrown, formatValue, safely } from "./format.js";
import { AssertionError } from "./matchers.js";
import { NotAwaitedError } from "./openAssertions.js";

export class TimeoutError extends Error {}

export interface Failure {
  error: TestError;
  failureReason?: FailureReason;
}

function isInstance<T>(value: unknown, type: abstract new (...args: never[]) => T): value is T {
  return safely(() => value instanceof type) === true;
}

// The text of an object without a toString() of its own doesn't tell anything about it.
function describeThrownValue(value: unknown): string {
  if (typeof value === "function") return formatValue(value);
  const text = describeThrown(value);
  const saysNothing = typeof value === "object" && (text.startsWith("[object ") || safely(() => Array.isArray(value)) === true);
  return saysNothing ? formatValue(value) : text;
}

// A test can throw anything, also a value that throws again when it is read.
export function serializeError(err: unknown): TestError {
  if (isInstance(err, NotAwaitedError)) return withNotAwaitedHint(serializeError(err.reason), err);
  if (!isInstance(err, Error)) return { message: describeThrownValue(err) };
  const message = safely(() => String(err.message)) ?? describeThrown(err);
  const stack = stackText(safely(() => err.stack));
  if (isInstance(err, AssertionError) && err.expected !== undefined && err.actual !== undefined) {
    return { message, stack, matcher: err.matcher, expected: err.expected, actual: err.actual };
  }
  return { message, stack };
}

export function toFailure(err: unknown): Failure {
  const error = serializeError(err);
  return isInstance(err, TimeoutError) ? { error, failureReason: "timeout" } : { error };
}

function withNotAwaitedHint(error: TestError, { site }: NotAwaitedError): TestError {
  const { location } = site;
  // Without the way from the temporary directory of the bundle to the project.
  const file = location?.file.replace(/^(?:\.\.\/)+/, "");
  const where = location === undefined ? "" : ` at ${file}:${location.line}:${location.column}`;
  return {
    ...error,
    message: `${error.message}\n\nThe assertion${where} wasn't awaited: put "await" in front of its expect(), or return its promise.`,
    // The stack of an error that is thrown after an await doesn't lead back to the test.
    stack: site.stack ?? error.stack,
  };
}

// V8 puts the name and the message of the error before the frames.
function withoutHeader(stack: string, message: string): string {
  const [name = ""] = /^[A-Za-z_$][\w$.]*/.exec(stack) ?? [];
  const header = [`${name}: ${message}`, name].find((line) => line !== "" && stack.startsWith(`${line}\n`));
  return header === undefined ? stack : stack.slice(header.length + 1);
}

export function addFailure(first: Failure | undefined, next: Failure | undefined, source: string): Failure | undefined {
  if (first === undefined || next === undefined) return first ?? next;
  const { error } = first;
  const stacks = [error, next.error].map(({ stack, message }) => stack && withoutHeader(stack, message).trimEnd());
  return {
    ...first,
    error: {
      ...error,
      message: `${error.message}\n\n${source} failed too: ${next.error.message}`,
      stack: stacks[1] ? [stacks[0], `${source}:`, stacks[1]].filter(Boolean).join("\n") : stacks[0],
    },
  };
}
