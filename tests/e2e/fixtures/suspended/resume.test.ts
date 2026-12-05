/// <reference types="../../../../src/agent-runtime/globals.d.ts" />
// Fixture for tests/e2e/aborted-run.mjs: with --suspended the target stays suspended until a test resumes it.
describe("suspended", () => {
  it("resumes the target", async () => {
    await fridaTest.resume();
    await fridaTest.resume();
  });
});

export {};
