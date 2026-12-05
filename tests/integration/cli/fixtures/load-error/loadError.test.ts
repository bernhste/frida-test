/// <reference types="../../../../../src/agent-runtime/globals.d.ts" />
// Fixture for tests/integration/cli/load-error.mjs: a suite that throws while the agent bundle loads, before any test is
// registered (like a suite reading `ObjC.classes` at the top level on Android). frida-test must report this
// error with its stack instead of "unable to find method 'runTests'". It lives outside tests/integration/suites/
// because it breaks every bundle it is part of.
throw new Error("boom at load");

describe("never registered", () => {
  it("is never run", () => {});
});

export {};
