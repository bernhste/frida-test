/// <reference types="../../../src/agent-runtime/globals.d.ts" />
describe("it.skip", () => {
  let skippedRan = false;

  it.skip("is not executed", () => {
    skippedRan = true;
  });

  it("does not run a test marked .skip", () => {
    expect(skippedRan).toBeFalsy();
  });
});

describe("describe.skip", () => {
  let ranInsideSkippedSuite = false;

  describe.skip("a skipped suite", () => {
    it("is not executed", () => {
      ranInsideSkippedSuite = true;
    });
  });

  it("does not run anything inside a suite marked .skip", () => {
    expect(ranInsideSkippedSuite).toBeFalsy();
  });
});

export {};
