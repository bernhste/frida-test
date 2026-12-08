/// <reference types="../../../../../src/agent-runtime/globals.d.ts" />
throw new Error("boom at load");

describe("never registered", () => {
  it("is never run", () => {});
});

export {};
