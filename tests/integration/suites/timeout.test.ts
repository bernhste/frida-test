/// <reference types="../../../src/agent-runtime/globals.d.ts" />
describe("per-test timeout", () => {
  it("accepts a custom timeout and still passes when it finishes in time", () => {
    expect(1 + 1).toBe(2);
  }, 1000);

  it("falls back to the default timeout when none is given", async () => {
    await Promise.resolve();
    expect(true).toBeTruthy();
  });
});

export {};
