import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import type { JavaBridge } from "../../src/agent-runtime/javaBridge.js";
import type { RunOptions, RunSummary } from "../../src/host/protocol.js";

interface Gum {
  rpc: { exports: Record<string, unknown> };
  send: (message: { type: string }) => void;
}

let messages: string[];
const gum = globalThis as unknown as Gum;

beforeEach(() => {
  jest.resetModules();
  messages = [];
  gum.send = ({ type }) => void messages.push(type);
  gum.rpc = { exports: {} };
});
afterEach(() => {
  jest.useRealTimers();
});

async function loadAgent(java?: JavaBridge): Promise<(options: RunOptions) => Promise<RunSummary>> {
  jest.doMock("../../src/agent-runtime/javaBridge", () => ({ Java: java }));
  await import("../../src/agent-runtime/agentRuntime.js");
  const runTests = gum.rpc.exports.runTests as (verbose: boolean, options: RunOptions) => Promise<RunSummary>;
  return (options) => runTests(false, options);
}

it("keeps the exports that the test files set while they load, next to runTests, but not dispose, which Frida calls on unload", async () => {
  const add = (a: number, b: number) => a + b;
  gum.rpc.exports = { add, dispose: () => new Promise(() => {}) };
  await loadAgent();
  expect(gum.rpc.exports).toEqual({ add, runTests: expect.any(Function) });
  expect(messages).toEqual(["agent-ready"]);
});

it("waits for a callback of Java.perform() before it collects the tests", async () => {
  let start = () => {};
  const runTests = await loadAgent({ available: true, perform: (callback) => void (start = callback) });
  const summary = runTests({ waitForApp: true });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(messages).toEqual(["agent-ready"]);
  start();
  await summary;
  expect(messages).toEqual(["agent-ready", "run-started", "run-finished"]);
});

it("runs the tests after 10 seconds without the app, and says so", async () => {
  jest.useFakeTimers();
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  const runTests = await loadAgent({ available: true, perform: () => {} });
  const summary = runTests({ waitForApp: true });
  await jest.advanceTimersByTimeAsync(9_999);
  expect(messages).toEqual(["agent-ready"]);
  await jest.advanceTimersByTimeAsync(1);
  await summary;
  expect(messages).toContain("run-finished");
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("after 10 seconds"));
  warn.mockRestore();
});

it.each<[string, JavaBridge | undefined, RunOptions]>([
  ["the project doesn't use Java", undefined, { waitForApp: true }],
  ["the target has no Java", { available: false, perform: () => {} }, { waitForApp: true }],
  ["the host doesn't ask for it", { available: true, perform: () => {} }, {}],
  [
    "Java.perform() fails",
    {
      available: true,
      perform: () => {
        throw new Error("no VM");
      },
    },
    { waitForApp: true },
  ],
])("doesn't wait when %s", async (_name, java, options) => {
  const runTests = await loadAgent(java);
  await runTests(options);
  expect(messages).toContain("run-finished");
});
