import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import * as agent from "../../src/agent-runtime/registry.js";
import type { AgentMessage, RunOptions, RunSummary } from "../../src/host/protocol.js";

const MAX_TIMER_MS = 2 ** 31 - 1;
const hang = () => new Promise<void>(() => {});

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  agent.registry.length = 0;
});

async function run(options?: RunOptions): Promise<{ steps: [string, number][]; summary: RunSummary }> {
  const steps: [string, number][] = [];
  const emit = (message: AgentMessage) => {
    if (message.type === "step-started") steps.push([message.step, message.timeoutMs]);
  };
  const result = agent.runTests(agent.registry, emit, false, options);
  await jest.runAllTimersAsync();
  return { steps, summary: await result };
}

const errorsOf = (summary: RunSummary) => summary.testSuitesResults[0].testResult?.children?.map((child) => child.error?.message);

describe("timeouts of the agent's steps", () => {
  it("multiplies the default timeout, a test's own timeout and those of all hooks, for one run only", async () => {
    agent.describe("suite", () => {
      agent.beforeAll(() => {});
      agent.beforeEach(() => {});
      agent.afterEach(() => {});
      agent.afterAll(() => {});
      agent.it("default", () => {});
      agent.it("own", () => {}, 100);
    });
    const stepsWith = (defaultMs: number, ownMs: number) => [
      ["beforeAll", defaultMs],
      ["beforeEach", defaultMs],
      ["test", defaultMs],
      ["afterEach", defaultMs],
      ["beforeEach", defaultMs],
      ["test", ownMs],
      ["afterEach", defaultMs],
      ["afterAll", defaultMs],
    ];

    expect((await run({ timeoutFactor: 1.5 })).steps).toEqual(stepsWith(7500, 150));
    expect((await run()).steps).toEqual(stepsWith(5000, 100));
  });

  it("fails a hanging test after the announced timeout, which its error names", async () => {
    agent.describe("suite", () => {
      agent.it("default", hang);
      agent.it("own", hang, 100);
    });
    const start = Date.now();
    const { summary } = await run({ timeoutFactor: 4 });
    expect(errorsOf(summary)).toEqual(['Test "default" timed out after 20000ms', 'Test "own" timed out after 400ms']);
    expect(Date.now() - start).toBe(20_400);
  });

  it.each(["beforeAll", "beforeEach", "afterEach", "afterAll"] as const)("fails a hanging %s hook after the multiplied timeout", async (hook) => {
    agent.describe("suite", () => {
      agent[hook](hang);
      agent.it("test", () => {});
    });
    const start = Date.now();
    const { summary } = await run({ timeoutFactor: 2 });
    expect(JSON.stringify(summary)).toContain("Hook timed out after 10000ms");
    expect(Date.now() - start).toBe(10_000);
  });

  it("rounds to whole milliseconds between 1 and the largest delay of a timer", async () => {
    agent.describe("suite", () => {
      agent.it("rounded", () => {}, 3);
      agent.it("smallest", () => {}, 1);
      agent.it("largest", () => {}, MAX_TIMER_MS);
    });
    expect((await run({ timeoutFactor: 1.2 })).steps).toEqual([
      ["test", 4],
      ["test", 1],
      ["test", MAX_TIMER_MS],
    ]);
    expect((await run({ timeoutFactor: 0.001 })).steps.slice(0, 2)).toEqual([
      ["test", 1],
      ["test", 1],
    ]);
  });
});
