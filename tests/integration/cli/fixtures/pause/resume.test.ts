/// <reference types="../../../../../src/agent-runtime/globals.d.ts" />
// Fixture for tests/integration/cli/aborted-run.mjs: with --pause the target stays paused until a test resumes it.
describe("pause", () => {
  it("resumes the target", async () => {
    await fridaTest.resume();
    await fridaTest.resume();
  });
});

export {};
