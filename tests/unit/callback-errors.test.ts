import { describe, expect, it } from "@jest/globals";
import { callbackError, CallbackErrors, MAX_CALLBACK_ERRORS_PER_STEP, withCallbackErrors } from "../../src/host/callback-errors.js";

describe("callbackError", () => {
  it("says that a callback threw, in the message and in the first line of the stack", () => {
    expect(callbackError("TypeError: not a function", "TypeError: not a function\n    at f (a.test.ts:3:1)")).toEqual({
      message: "Uncaught in a callback: not a function",
      stack: "TypeError: Uncaught in a callback: not a function\n    at f (a.test.ts:3:1)",
    });
  });

  it("keeps a stack that doesn't start with the description, and a thrown value as it is", () => {
    expect(callbackError("Error: boom", "    at f (a.test.ts:3:1)").stack).toBe("Error: Uncaught in a callback: boom\n    at f (a.test.ts:3:1)");
    expect(callbackError("code: 7", undefined)).toEqual({ message: "Uncaught in a callback: code: 7" });
  });
});

describe("withCallbackErrors", () => {
  const collect = (...messages: string[]) => {
    const errors = new CallbackErrors();
    for (const message of messages) errors.add({ message, stack: `Error: ${message}\n    at f` });
    return errors;
  };

  it("is the only error as it is", () => {
    expect(withCallbackErrors(undefined, collect("a"))).toEqual({ message: "a", stack: "Error: a\n    at f" });
  });

  it("keeps the error of the test first, with its comparison, and adds the others to its stack", () => {
    const own = { message: "own", matcher: "toBe", expected: "1", actual: "2" };
    expect(withCallbackErrors(own, collect("a", "b"))).toEqual({ ...own, stack: "own\n\nError: a\n    at f\n\nError: b\n    at f" });
  });

  it("keeps a bounded number of errors and tells how many it left out", () => {
    const errors = collect(...Array.from({ length: MAX_CALLBACK_ERRORS_PER_STEP + 3 }, (_, i) => `e${i}`));
    const { stack } = withCallbackErrors(undefined, errors);
    expect(stack).toContain(`e${MAX_CALLBACK_ERRORS_PER_STEP - 1}\n`);
    expect(stack).not.toContain(`e${MAX_CALLBACK_ERRORS_PER_STEP}\n`);
    expect(stack).toMatch(/3 more error\(s\) in callbacks not kept$/);
  });
});
