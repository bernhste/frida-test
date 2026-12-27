/// <reference types="../../../../../src/agent-runtime/globals.d.ts" />
// Used by tests/integration/cli/reporting.mjs, which checks the line numbers below: keep them where they are.
function throwInTimer(message: string): void {
  setTimeout(() => {
    throw new Error(message);
  }, 0);
}
const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

afterAll(() => throwInTimer("in the top-level afterAll"));

describe("Callbacks", () => {
  beforeAll(() => throwInTimer("in beforeAll"));
  it("passes on its own", () => throwInTimer("in the test"));
  it("fails on its own", async () => {
    throwInTimer("besides the failure");
    await turn();
    expect(1).toBe(2);
  });
  it("calls a NativeCallback that throws", () => {
    const callback = new NativeCallback(
      () => {
        throw new TypeError("in a NativeCallback");
      },
      "void",
      [],
    );
    new NativeFunction(callback, "void", [])();
  });
  it("is not affected", turn);
});

export {};
