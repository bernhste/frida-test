/// <reference types="../../../../../src/agent-runtime/globals.d.ts" />
// Fixture for tests/integration/cli/aborted-run.mjs: a test that blocks the agent's JavaScript thread for good, so the agent can
// no longer enforce its own timeout. frida-test must abort the run from the host, blame this test, and report the
// tests after it as not run. Lives outside tests/integration/suites/ because it breaks every run it is part of.
describe("blocked", () => {
  it("passes before the block", () => {
    expect(1).toBe(1);
  });

  it("blocks the agent thread", () => {
    for (;;) {}
  }, 300);

  it("is not run after the block", () => {});
});

export {};
