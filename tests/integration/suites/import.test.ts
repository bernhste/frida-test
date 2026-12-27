/// <reference types="../../../src/agent-runtime/globals.d.ts" />
import { returnOne } from "./import.js";

rpc.exports = { returnOne };

describe("Test suites with imports", () => {
  it("should import an external module properly", () => {
    expect(returnOne()).toBe(1);
  });

  it("should keep the RPC exports that a file sets while it loads", () => {
    expect(rpc.exports.returnOne).toBe(returnOne);
    expect(typeof rpc.exports.runTests).toBe("function");
  });
});
export {};
