/// <reference types="../../../../../src/agent-runtime/globals.d.ts" />
// Fixture for tests/integration/cli/aborted-run.mjs: a plain suite, which runs only with --isolate (each file in its own target).
describe("survivor", () => {
  it("passes in its own target", () => {
    expect(true).toBe(true);
  });
});

export {};
