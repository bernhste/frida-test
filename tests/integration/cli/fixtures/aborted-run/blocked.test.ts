/// <reference types="../../../../../src/agent-runtime/globals.d.ts" />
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
