/// <reference types="../../../../../src/agent-runtime/globals.d.ts" />
// Used by tests/integration/cli/reporting.mjs, which checks the line numbers below: keep them where they are.
describe("Reporting", () => {
  beforeEach(() => console.log("before each"));
  it("logs from the test", () => {
    console.warn("from the test");
  });
  describe("SSL", () => {
    it("fails with a diff", () => {
      expect({ host: "example.org", pins: ["a", "b"] }).toEqual({ host: "example.org", pins: ["a", "c"] });
    });
  });
});

describe("Other", () => {
  beforeAll(() => console.log("other beforeAll"));
  it("is filtered out by name", () => {});
});

describe("Values", () => {
  it("diffs only what toEqual compares", () => {
    expect({ type: "int", value: 42, name: undefined } as object).toEqual({ type: "int", value: 43 });
  });
});

export {};
