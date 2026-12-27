/// <reference types="../../../../../src/agent-runtime/globals.d.ts" />
describe("survivor", () => {
  it("passes in its own target", () => {
    console.log(`target pid ${Process.id}`);
    expect(true).toBe(true);
  });
});

export {};
