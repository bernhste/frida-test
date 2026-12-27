/// <reference types="../../../../../src/agent-runtime/globals.d.ts" />
describe("waits", () => {
  it("waits for the time limit", async () => {
    console.log(`target pid ${Process.id}`);
    await new Promise<void>((resolve) => setTimeout(resolve, 60_000));
  }, 90_000);

  it("is not run after the time limit", () => {});
  it.skip("is skipped", () => {});
});

export {};
