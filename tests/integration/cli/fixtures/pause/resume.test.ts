/// <reference types="../../../../../src/agent-runtime/globals.d.ts" />
describe("pause", () => {
  it("resumes the target", async () => {
    await fridaTest.resume();
    await fridaTest.resume();
  });
});

export {};
