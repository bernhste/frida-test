import type { TestError } from "./protocol.js";

// A hook that throws at each call must not fill the report.
export const MAX_CALLBACK_ERRORS_PER_STEP = 10;

export class CallbackErrors {
  readonly kept: TestError[] = [];
  dropped = 0;

  add(error: TestError): void {
    if (this.kept.length < MAX_CALLBACK_ERRORS_PER_STEP) this.kept.push(error);
    else this.dropped++;
  }
}

const ERROR_WITH_NAME = /^([A-Za-z_$][\w$.]*): ([^]*)$/;

// Frida describes an error as "Name: message", and starts its stack with that. A thrown value that is no error has no stack.
export function callbackError(description: string, stack: string | undefined): TestError {
  const [, name = "Error", text = description] = (stack === undefined ? null : ERROR_WITH_NAME.exec(description)) ?? [];
  const message = `Uncaught in a callback: ${text}`;
  if (stack === undefined) return { message };
  const frames = stack.startsWith(description) ? stack.slice(description.length) : `\n${stack}`;
  return { message, stack: `${name}: ${message}${frames}` };
}

// The stack is the only field that every reporter prints and that has room for more than one error.
export function withCallbackErrors(own: TestError | undefined, { kept, dropped }: CallbackErrors): TestError {
  const [first, ...others] = own === undefined ? kept : [own, ...kept];
  if (others.length === 0 && dropped === 0) return first;
  const texts = [first, ...others].map(({ message, stack }) => stack ?? message);
  if (dropped > 0) texts.push(`… ${dropped} more error(s) in callbacks not kept`);
  return { ...first, stack: texts.join("\n\n") };
}
