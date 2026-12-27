import { expect, it, jest } from "@jest/globals";

it("keeps the exports that the test files set while they load, next to runTests", async () => {
  const add = (a: number, b: number) => a + b;
  const send = jest.fn();
  const gum = Object.assign(globalThis as unknown as { rpc: { exports: Record<string, unknown> } }, { rpc: { exports: { add } }, send });

  await import("../../src/agent-runtime/agentRuntime.js");

  expect(gum.rpc.exports).toEqual({ add, runTests: expect.any(Function) });
  expect(send).toHaveBeenCalledWith({ type: "agent-ready" });
});
