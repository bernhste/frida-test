/// <reference types="../../../../../src/agent-runtime/globals.d.ts" />
describe("timeout factor", () => {
  it("takes 200 ms", async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 200));
  }, 100);
});

export {};
