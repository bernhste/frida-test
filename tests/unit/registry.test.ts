import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import * as agent from "../../src/agent-runtime/registry.js";
import { isAgentMessage, isRunSummary, type AgentMessage, type RunOptions, type RunSummary, type TestResult } from "../../src/host/protocol.js";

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

const noop = () => {};
const boom = () => {
  throw new Error("boom");
};

// Runs without a mocked clock, checks everything that the host would refuse, and lists every result as "path: status".
async function results(options?: RunOptions, runtime: typeof agent = agent): Promise<{ list: string[]; summary: RunSummary }> {
  jest.useRealTimers();
  const summary = await runtime.runTests(
    runtime.registry,
    (message) => expect(isAgentMessage(message) ? "valid" : message).toBe("valid"),
    false,
    options,
  );
  expect(isRunSummary(summary)).toBe(true);
  const list: string[] = [];
  const visit = (result: TestResult, parentPath: string[]) => {
    const path = [...parentPath, result.name];
    list.push(`${path.join(" > ")}: ${result.status}`);
    result.children?.forEach((child) => visit(child, path));
  };
  for (const suite of summary.testSuitesResults) if (suite.testResult) visit(suite.testResult, []);
  return { list, summary };
}

const countsOf = ({ passed, failed, skipped }: RunSummary) => ({ passed, failed, skipped });

describe("a describe() that throws while it registers its tests", () => {
  const registerBrokenSuite = (hook: () => void) => {
    agent.describe("outer", () => {
      agent.beforeAll(hook);
      agent.afterAll(hook);
      agent.it("sibling", noop);
      agent.describe("middle", () => {
        agent.describe("broken", () => {
          agent.it("registered", noop);
          boom();
        });
      });
    });
  };
  const failedList = [
    "outer: failed",
    "outer > sibling: skipped",
    "outer > middle: failed",
    "outer > middle > broken: failed",
    "outer > middle > broken > registered: failed",
  ];

  it("fails below a describe() that the filter skips, without running its hooks", async () => {
    const hook = jest.fn();
    registerBrokenSuite(hook);
    const { list, summary } = await results({ testNamePattern: "nothing has this name" });
    expect(list).toEqual(failedList);
    expect(countsOf(summary)).toEqual({ passed: 0, failed: 1, skipped: 1 });
    expect(JSON.stringify(summary)).toContain('"message":"boom"');
    expect(hook).not.toHaveBeenCalled();
  });

  it("fails below a describe() that an .only elsewhere skips", async () => {
    const hook = jest.fn();
    registerBrokenSuite(hook);
    agent.it.only("focused", noop);
    expect((await results()).list).toEqual([...failedList, "focused: passed"]);
    expect(hook).not.toHaveBeenCalled();
  });

  it("fails when the .skip is on itself", async () => {
    agent.describe.skip("skipped", boom);
    expect((await results()).list).toEqual(["skipped: failed"]);
  });

  it("is skipped by a .skip above it", async () => {
    agent.describe.skip("skipped parent", () => agent.describe("broken", boom));
    agent.describe("grandparent", () => {
      agent.it("runs", noop);
      agent.describe.skip("parent", () => agent.describe("broken", boom));
    });
    for (const testNamePattern of [undefined, "runs"]) {
      const { list, summary } = await results({ testNamePattern });
      expect(list).toEqual([
        "skipped parent: skipped",
        "skipped parent > broken: skipped",
        "grandparent: passed",
        "grandparent > runs: passed",
        "grandparent > parent: skipped",
        "grandparent > parent > broken: skipped",
      ]);
      expect(summary.failed).toBe(0);
    }
  });
});

describe(".only together with .skip", () => {
  it.each<[string, () => void]>([
    ["it.only in describe.skip", () => agent.describe.skip("skipped", () => agent.it.only("test", noop))],
    ["describe.only in describe.skip", () => agent.describe.skip("skipped", () => agent.describe.only("inner", () => agent.it("test", noop)))],
    [
      "it.only two levels below describe.skip",
      () => agent.describe.skip("skipped", () => agent.describe("inner", () => agent.it.only("test", noop))),
    ],
    ["describe.only with only skipped tests", () => agent.describe.only("skipped", () => agent.it.skip("test", noop))],
    [
      "describe.only with only a skipped describe",
      () => agent.describe.only("skipped", () => agent.describe.skip("inner", () => agent.it("test", noop))),
    ],
  ])("%s focuses nothing, so that the other tests run", async (_name, register) => {
    register();
    agent.describe("suite", () => agent.it("fails", boom));
    const { list, summary } = await results();
    expect(list.slice(-2)).toEqual(["suite: failed", "suite > fails: failed"]);
    expect(countsOf(summary)).toEqual({ passed: 0, failed: 1, skipped: 1 });
  });

  it("still focuses with an .only that isn't skipped", async () => {
    agent.describe.skip("skipped", () => agent.it.only("test", noop));
    agent.describe("suite", () => {
      agent.it("other", boom);
      agent.describe.only("focused", () => {
        agent.it("runs", noop);
        agent.it.skip("doesn't run", boom);
      });
    });
    expect(countsOf((await results()).summary)).toEqual({ passed: 1, failed: 0, skipped: 3 });
  });

  it("focuses a describe.only that throws before its first test", async () => {
    agent.describe.only("broken", boom);
    agent.describe("suite", () => agent.it("other", noop));
    expect((await results()).list).toEqual(["broken: failed", "suite: skipped", "suite > other: skipped"]);
  });
});

describe("invalid arguments", () => {
  const untyped = agent as unknown as Record<"describe" | "it", { (...args: unknown[]): void; skip(...args: unknown[]): void }>;
  const messages = (summary: RunSummary) => summary.testSuitesResults[0].testResult?.children?.map((child) => child.error?.message);

  it("fails a test without a function, unless it is skipped", async () => {
    agent.describe("suite", () => {
      untyped.it("missing");
      untyped.it("a number", 1234);
      untyped.it.skip("skipped");
    });
    const { list, summary } = await results();
    expect(list).toEqual(["suite: failed", "suite > missing: failed", "suite > a number: failed", "suite > skipped: skipped"]);
    expect(messages(summary)).toEqual([
      'it("missing") needs a function as its second argument, but got undefined',
      'it("a number") needs a function as its second argument, but got 1234',
      undefined,
    ]);
  });

  it("fails a describe() without a function", async () => {
    untyped.describe("suite");
    const { summary } = await results();
    expect(summary.testSuitesResults[0].testResult?.error?.message).toBe(
      'describe("suite") needs a function as its second argument, but got undefined',
    );
  });

  it.each(["beforeAll", "beforeEach", "afterEach", "afterAll"] as const)("fails a %s hook without a function", async (hook) => {
    agent.describe("suite", () => {
      agent[hook](undefined as unknown as () => void);
      agent.it("test", noop);
    });
    const { summary } = await results();
    expect(summary.failed).toBe(1);
    expect(JSON.stringify(summary)).toContain(`${hook}() needs a function, but got undefined`);
  });

  it.each<[string, unknown]>([
    ["NaN", NaN],
    ["{}", {}],
    ["5n", 5n],
  ])("fails a test with the timeout %s and goes on", async (text, timeoutMs) => {
    agent.describe("suite", () => {
      untyped.it("test", noop, timeoutMs);
      agent.it("next", noop);
    });
    const { list, summary } = await results();
    expect(list.slice(1)).toEqual(["suite > test: failed", "suite > next: passed"]);
    expect(messages(summary)?.[0]).toBe(`it("test") needs a number of milliseconds as its timeout, but got ${text}`);
  });

  it("uses a name that isn't a string as text", async () => {
    class Parser {}
    const unreadable = Proxy.revocable({}, {});
    unreadable.revoke();
    untyped.describe(Parser, () => {
      for (const name of [42, function parse() {}, () => {}, undefined, null, Symbol("s"), Object.create(null), unreadable.proxy])
        untyped.it(name, noop);
    });
    const { list } = await results({ testNamePattern: "parser" });
    expect(list).toEqual([
      "Parser: passed",
      "Parser > 42: passed",
      "Parser > parse: passed",
      "Parser > [Function]: passed",
      "Parser > undefined: passed",
      "Parser > null: passed",
      "Parser > Symbol(s): passed",
      "Parser > [object Object]: passed",
      "Parser > an unreadable value: passed",
    ]);
  });
});

describe("unusual thrown values", () => {
  const revoked = () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    return proxy;
  };
  const throwing = (error: Error, ...keys: string[]) => {
    for (const key of keys) Object.defineProperty(error, key, { get: boom });
    return error;
  };

  it.each<[string, () => unknown, string]>([
    ["an object without a prototype", () => Object.create(null), "[object Object]"],
    ["a revoked proxy", revoked, "an unreadable value"],
    ["an error whose message can't be read", () => throwing(new Error("text"), "message"), "[object Error]"],
    ["an error whose message is an object without a prototype", () => Object.assign(new Error(), { message: Object.create(null) }), "[object Error]"],
    ["an error whose stack can't be read", () => throwing(new Error("text"), "stack"), "text"],
    ["an error whose stack is a revoked proxy", () => Object.defineProperty(new Error("text"), "stack", { value: revoked() }), "text"],
  ])("keeps the results of the suite after %s", async (_name, create, message) => {
    agent.describe("suite", () => {
      agent.it("before", noop);
      agent.it("throws", () => {
        throw create();
      });
      agent.it("rejects", async () => {
        throw create();
      });
      agent.it("after", noop);
    });
    agent.describe("hook", () => {
      agent.beforeAll(() => {
        throw create();
      });
      agent.it("test", noop);
    });
    agent.describe("registration", () => {
      throw create();
    });
    const { list, summary } = await results();
    expect(list).toEqual([
      "suite: failed",
      "suite > before: passed",
      "suite > throws: failed",
      "suite > rejects: failed",
      "suite > after: passed",
      "hook: failed",
      "hook > test: failed",
      "registration: failed",
    ]);
    expect(errorsOf(summary)).toEqual([undefined, message, message, undefined]);
  });
});

describe("durations", () => {
  it("don't use a Date.now that a test replaced", async () => {
    jest.useRealTimers();
    const mock = jest.spyOn(Date, "now");
    try {
      agent.describe("suite", () => {
        agent.it("test", () => {
          mock.mockReturnValue(Number.MAX_SAFE_INTEGER);
        });
      });
      const { summary } = await results();
      expect(summary.durationMs).toBeLessThan(60_000);
    } finally {
      mock.mockRestore();
    }
  });

  it("aren't negative when the clock is set back", async () => {
    jest.useRealTimers();
    let clock = 1_000_000;
    const mock = jest.spyOn(Date, "now").mockImplementation(() => clock);
    try {
      let isolated: typeof agent = agent;
      await jest.isolateModulesAsync(async () => {
        isolated = await import("../../src/agent-runtime/registry.js");
      });
      isolated.describe("suite", () => {
        isolated.it("test", () => {
          clock -= 60_000;
        });
      });
      const { summary } = await results(undefined, isolated);
      expect([summary.durationMs, summary.testSuitesResults[0].testResult?.durationMs]).toEqual([0, 0]);
    } finally {
      mock.mockRestore();
    }
  });
});
