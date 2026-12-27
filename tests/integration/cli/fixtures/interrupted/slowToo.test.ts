/// <reference types="../../../../../src/agent-runtime/globals.d.ts" />
describe("slow too", () => {
  it("takes 20 s", async () => {
    console.log(`target pid ${Process.id}`);
    await new Promise<void>((resolve) => setTimeout(resolve, 20_000));
  }, 30_000);
});

export {};
