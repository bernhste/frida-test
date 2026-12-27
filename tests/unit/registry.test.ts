import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { isAgentMessage, isRunSummary, type AgentMessage, type RunOptions, type RunSummary, type TestResult } from "../../src/host/protocol.js";

const MAX_TIMER_MS = 2 ** 31 - 1;
const hang = () => new Promise<void>(() => {});

type Agent = typeof import("../../src/agent-runtime/registry.js");
type Modifiers = typeof import("../../src/agent-runtime/modifiers.js");
let agent: Agent;
let expectInAgent: Modifiers["createExpectMatcher"];

// The registry is empty at first, and keeps the timers and the clock from when it is loaded.
async function loadAgent(): Promise<void> {
  jest.resetModules();
  agent = await import("../../src/agent-runtime/registry.js");
  ({ createExpectMatcher: expectInAgent } = await import("../../src/agent-runtime/modifiers.js"));
}

beforeEach(loadAgent);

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
  beforeEach(async () => {
    jest.useFakeTimers();
    await loadAgent();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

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
    expect(JSON.stringify(summary)).toContain(`"message":"${hook} hook timed out after 10000ms"`);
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

// Checks everything that the host would refuse, and lists every result as "path: status".
async function results(options?: RunOptions): Promise<{ list: string[]; summary: RunSummary; messages: AgentMessage[] }> {
  const messages: AgentMessage[] = [];
  const summary = await agent.runTests(agent.registry, (message) => void messages.push(message), false, options);
  for (const message of messages) expect(isAgentMessage(message) ? "valid" : message).toBe("valid");
  expect(isRunSummary(summary)).toBe(true);
  expect(messages.flatMap((message) => (message.type === "test-suite-finished" ? [message.result] : []))).toEqual(summary.testSuitesResults);
  const list: string[] = [];
  const visit = (result: TestResult, parentPath: string[]) => {
    const path = [...parentPath, result.name];
    list.push(`${path.join(" > ")}: ${result.status}`);
    result.children?.forEach((child) => visit(child, path));
  };
  for (const suite of summary.testSuitesResults) if (suite.testResult) visit(suite.testResult, []);
  return { list, summary, messages };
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
    "outer > middle > broken > registered: skipped",
  ];

  it("fails below a describe() that the filter skips, without running its hooks", async () => {
    const hook = jest.fn(noop);
    registerBrokenSuite(hook);
    const { list, summary } = await results({ testNamePattern: "nothing has this name" });
    expect(list).toEqual(failedList);
    expect(countsOf(summary)).toEqual({ passed: 0, failed: 1, skipped: 2 });
    expect(JSON.stringify(summary)).toContain('"message":"boom"');
    expect(hook).not.toHaveBeenCalled();
  });

  it("fails below a describe() that an .only elsewhere skips", async () => {
    const hook = jest.fn(noop);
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
  let untyped: Record<"describe" | "it", { (...args: unknown[]): void; skip(...args: unknown[]): void }>;
  beforeEach(() => {
    untyped = agent as unknown as typeof untyped;
  });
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
    ["an object", () => ({ code: 5 }), "{\n  code: 5,\n}"],
    ["an object with a text of its own", () => ({ toString: () => "my text" }), "my text"],
    ["an array", () => [1, "a"], '[\n  1,\n  "a",\n]'],
    ["a function", () => noop, "[Function noop]"],
    ["a string", () => "[object Object]", "[object Object]"],
    ["an object without a prototype", () => Object.create(null), "{}"],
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
    let clock = 1_000_000;
    const mock = jest.spyOn(Date, "now").mockImplementation(() => clock);
    try {
      await loadAgent();
      agent.describe("suite", () => {
        agent.it("test", () => {
          clock -= 60_000;
        });
      });
      const { summary } = await results();
      expect([summary.durationMs, summary.testSuitesResults[0].testResult?.durationMs]).toEqual([0, 0]);
    } finally {
      mock.mockRestore();
    }
  });
});

const childErrors = (summary: RunSummary, suite = 0) => summary.testSuitesResults[suite].testResult?.children?.map((child) => child.error?.message);

describe("a test file or describe() without tests", () => {
  const noTestInFile = /^No test was registered while the file loaded\. Call describe\(\) and it\(\) at the top level/;

  it("fails the file, also if it only has hooks, and names it", async () => {
    agent.beginFile("tests/a.test.ts", "a.test.ts");
    agent.beginFile("tests/b.test.ts", "b.test.ts");
    agent.describe("in b", () => agent.it("test", noop));
    agent.beforeAll(noop);
    const { list, summary, messages } = await results();
    expect(list).toEqual(["in b: passed", "in b > test: passed", "a.test.ts: failed"]);
    expect(summary.testSuitesResults[1].testResult?.error?.message).toMatch(noTestInFile);
    expect(countsOf(summary)).toEqual({ passed: 1, failed: 1, skipped: 0 });
    expect(messages.find((message) => message.type === "run-started")).toEqual({
      type: "run-started",
      suites: [{ name: "in b", tests: 1, skipped: 0 }],
    });
  });

  it("fails the file under a filter and next to an .only, but not one whose tests are all skipped", async () => {
    agent.beginFile("a", "a");
    agent.it.only("focused", noop);
    agent.beginFile("b", "b");
    agent.describe.skip("skipped", () => agent.it("test", noop));
    agent.beginFile("c", "c");
    const { list } = await results({ testNamePattern: "focused" });
    expect(list).toEqual(["focused: passed", "skipped: skipped", "skipped > test: skipped", "c: failed"]);
  });

  it("counts a test for the file that its location names, not for the one that was loading", async () => {
    const thisFile = new Error().stack?.match(/([^\s()]+registry\.test\.ts):/)?.[1] ?? "";
    agent.beginFile(thisFile, "this file");
    agent.beginFile("other", "other file");
    agent.it("test", noop);
    expect((await results()).list).toEqual(["test: passed", "other file: failed"]);
  });

  it("fails an empty describe() once, where it is empty", async () => {
    agent.describe("outer", () => {
      agent.describe("empty", noop);
    });
    const { list, summary } = await results();
    expect(list).toEqual(["outer: failed", "outer > empty: failed"]);
    expect(childErrors(summary)?.[0]).toMatch(/^describe\("empty"\) has no test\./);
    expect(summary.testSuitesResults[0].testResult?.error).toBeUndefined();
    expect(countsOf(summary)).toEqual({ passed: 0, failed: 1, skipped: 0 });
  });

  it("fails a describe() whose only content is an empty describe.skip()", async () => {
    agent.describe("outer", () => agent.describe.skip("inner", noop));
    const { list, summary } = await results();
    expect(list).toEqual(["outer: failed", "outer > inner: skipped"]);
    expect(summary.failed).toBe(1);
  });

  it("doesn't fail an empty describe() that .skip, an .only elsewhere or the filter skips", async () => {
    agent.describe.skip("skipped", () => agent.describe("inner", noop));
    expect((await results()).list).toEqual(["skipped: skipped", "skipped > inner: skipped"]);
    await loadAgent();
    agent.describe("empty", noop);
    agent.it.only("focused", noop);
    expect((await results()).list).toEqual(["empty: skipped", "focused: passed"]);
    await loadAgent();
    agent.describe("empty", noop);
    agent.it("named", noop);
    expect((await results({ testNamePattern: "named" })).list).toEqual(["empty: skipped", "named: passed"]);
  });
});

describe("calls after the tests were collected", () => {
  it("don't register anything, and are reported at the end with the step that was running", async () => {
    const hook = jest.fn(noop);
    const late = jest.fn(noop);
    agent.describe("suite", () => {
      agent.it("registers", () => {
        agent.describe("late describe", late);
        agent.it.skip("late test", late);
        agent.beforeEach(hook);
      });
      agent.it("next", noop);
      agent.afterAll(() => agent.it("from a hook", late));
    });
    const { list, summary } = await results();
    expect(list).toEqual([
      "suite: passed",
      "suite > registers: passed",
      "suite > next: passed",
      "(registered too late): failed",
      "(registered too late) > late describe: failed",
      "(registered too late) > late test: failed",
      "(registered too late) > beforeEach hook: failed",
      "(registered too late) > from a hook: failed",
    ]);
    const errors = childErrors(summary, 1);
    expect(errors?.[0]).toMatch(/^describe\("late describe"\) was called after the run had started, so its tests didn't run\./);
    expect(errors?.[0]).toMatch(/Running at that time: the test "suite > registers"\.$/);
    expect(errors?.[1]).toMatch(/^it\("late test"\) was called after the run had started, so it didn't run\./);
    expect(errors?.[2]).toMatch(/^beforeEach\(\) was called/);
    expect(errors?.[3]).toMatch(/Running at that time: an afterAll hook of "suite"\.$/);
    expect(summary.testSuitesResults[1].testResult?.children?.[0].location?.file).toMatch(/registry\.test\.ts$/);
    expect(countsOf(summary)).toEqual({ passed: 2, failed: 4, skipped: 0 });
    expect([hook, late].map((mock) => mock.mock.calls.length)).toEqual([0, 0]);
  });

  it("are possible again once the run is over", async () => {
    agent.it("first", () => agent.it("late", noop));
    await results();
    agent.registry.length = 0;
    agent.it("second", noop);
    expect((await results()).list).toEqual(["second: passed"]);
  });
});

describe("the end of a step", () => {
  it("leaves the frames that call the test out of the stack of its error", async () => {
    agent.it("test", () => {
      throw new Error("boom");
    });
    const { summary } = await results();
    const stack = summary.testSuitesResults[0].testResult?.error?.stack;
    expect(stack).toContain("registry.test.ts");
    expect(stack).not.toMatch(/registry\.ts/);
  });

  const blockFor = (ms: number) => {
    const end = performance.now() + ms;
    while (performance.now() < end);
  };

  it("fails a test and a hook that block the thread past their timeout", async () => {
    agent.describe("suite", () => {
      agent.it("blocks", () => blockFor(30), 10);
      agent.it("is fast", noop, 1000);
    });
    agent.describe("hook", () => {
      agent.beforeEach(() => blockFor(30));
      agent.it("test", noop);
    });
    const { summary } = await results({ timeoutFactor: 1 });
    expect(childErrors(summary)).toEqual(['Test "blocks" timed out after 10ms', undefined]);
    expect(summary.testSuitesResults[0].testResult?.children?.[0].failureReason).toBe("timeout");
    expect(childErrors((await results({ timeoutFactor: 0.002 })).summary, 1)).toEqual(["beforeEach hook timed out after 10ms"]);
  });

  it("keeps the own error of a test that blocked past its timeout", async () => {
    agent.it(
      "test",
      () => {
        blockFor(30);
        boom();
      },
      10,
    );
    expect((await results()).summary.testSuitesResults[0].testResult?.error?.message).toBe("boom");
  });

  it.each<[string, () => void]>([
    ["passed", noop],
    ["failed", boom],
  ])("lets one turn pass after a step that %s, before anything else is sent", async (_name, step) => {
    const events: string[] = [];
    const inNextTurn = (name: string) => () => {
      setTimeout(() => events.push(`callback of ${name}`), 0);
      step();
    };
    agent.describe("suite", () => {
      agent.afterAll(inNextTurn("afterAll"));
      agent.afterEach(inNextTurn("afterEach"));
      agent.it("test", inNextTurn("test"));
    });
    await agent.runTests(agent.registry, (message) => {
      events.push(message.type === "step-started" ? message.step : message.type);
    });
    expect(events).toEqual([
      "run-started",
      "test-suite-started",
      "test",
      "callback of test",
      "afterEach",
      "callback of afterEach",
      "test-finished",
      "afterAll",
      "callback of afterAll",
      "test-suite-finished",
    ]);
  });

  it("doesn't use timers that a test replaced", async () => {
    const original = globalThis.setTimeout;
    try {
      agent.it("replaces them", () => {
        globalThis.setTimeout = (() => 0) as unknown as typeof setTimeout;
      });
      const tooLong = new Promise((resolve) => original(() => resolve("too long"), 1000));
      expect(await Promise.race([results().then(({ list }) => list), tooLong])).toEqual(["replaces them: passed"]);
    } finally {
      globalThis.setTimeout = original;
    }
  });
});

describe("an assertion with .resolves or .rejects", () => {
  const later = <T = void>(value: T, ms = 5) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
  const laterRejected = (ms = 5) => new Promise<never>((_, reject) => setTimeout(() => reject(new Error("no")), ms));
  const failing = () => expectInAgent(later(1)).resolves.toBe(2);

  it("fails the test or hook that doesn't await it, with a hint and its place", async () => {
    agent.describe("suite", () => {
      agent.it("resolves", () => {
        void failing();
      });
      agent.it("rejects", () => {
        void expectInAgent(laterRejected()).rejects.toThrow("yes");
        void failing();
      });
      agent.it("doesn't reject", () => void expectInAgent(later(1)).rejects.not.toThrow());
      agent.it("holds", () => void expectInAgent(later(1)).resolves.toBe(1));
    });
    agent.describe("hook", () => {
      agent.afterEach(() => void failing());
      agent.it("test", noop);
    });
    const { list, summary } = await results();
    expect(list).toEqual([
      "suite: failed",
      "suite > resolves: failed",
      "suite > rejects: failed",
      "suite > doesn't reject: failed",
      "suite > holds: passed",
      "hook: failed",
      "hook > test: failed",
    ]);
    const error = summary.testSuitesResults[0].testResult?.children?.[0].error;
    expect(error?.message).toMatch(/^Expected 1 to be 2\n\nThe assertion at \S+registry\.test\.ts:\d+:\d+ wasn't awaited: put "await"/);
    expect(error).toMatchObject({ matcher: "toBe", expected: "2", actual: "1", stack: expect.stringContaining("registry.test.ts") });
    expect(error?.stack).not.toMatch(/^Error/);
    expect(childErrors(summary)?.[1]).toMatch(/^Expected promise to reject with a matching error/);
  });

  it("only counts for its own step when it never settles", async () => {
    agent.describe("suite", () => {
      agent.it("never", () => void expectInAgent<Promise<unknown>>(hang()).resolves.toBe(1), 20);
      agent.it("next", () => later<void>(undefined, 30));
    });
    const { summary } = await results();
    expect(childErrors(summary)).toEqual([
      `Test "never" timed out after 20ms, while it waited for an assertion with .resolves or .rejects that wasn't awaited`,
      undefined,
    ]);
  });

  it.each<[string, () => unknown]>([
    ["caught by the test", () => failing().catch(noop)],
    [
      "awaited in a try block",
      async () => {
        try {
          await failing();
        } catch {}
      },
    ],
    [
      "awaited later",
      async () => {
        const assertion = failing();
        await later(1, 20);
        await assertion.catch(noop);
      },
    ],
    ["given to Promise.all", () => Promise.all([failing(), failing()]).catch(noop)],
    ["given to Promise.allSettled", () => Promise.allSettled([failing()])],
    ["given to Promise.race", () => Promise.race([failing()]).catch(noop)],
    ["returned from an async function", () => (async () => failing())().catch(noop)],
    ["the subject of another assertion", () => expectInAgent(failing()).rejects.toThrow("to be 2")],
    ["followed by finally()", () => failing().finally(noop).catch(noop)],
  ])("is left to the test when it is %s", async (_name, test) => {
    agent.it("test", async () => void (await test()));
    expect((await results()).list).toEqual(["test: passed"]);
  });

  it("fails a test that returns it, without the hint", async () => {
    agent.it("test", failing);
    expect((await results()).summary.testSuitesResults[0].testResult?.error?.message).toBe("Expected 1 to be 2");
  });
});

describe("hooks at the top level of a test file", () => {
  let log: string[];
  // The stack of a call from a test file or a shared module. This file must not be in it.
  const inFile = (name: string, call: () => void) => {
    const NativeError = globalThis.Error;
    class LocatedError extends NativeError {
      constructor(message?: string) {
        super(message);
        this.stack = `Error\n    at register (/project/helper.ts:1:1)\n    at ${name}:3:4\n    at <anonymous> (/project/outer.test.ts:9:9)`.replace(
          name === "/project/setup.ts" ? /\n[^\n]*outer.*$/ : "",
          "",
        );
      }
    }
    globalThis.Error = LocatedError as ErrorConstructor;
    try {
      call();
    } finally {
      globalThis.Error = NativeError;
    }
  };
  const hooksOf = (name: string) => {
    for (const hook of ["beforeAll", "beforeEach", "afterEach", "afterAll"] as const) agent[hook](() => void log.push(`${name} ${hook}`));
  };
  const testOf = (name: string) => agent.it(name, () => void log.push(name));

  beforeEach(() => {
    log = [];
    agent.beginFile("a.test.ts", "tests/a.test.ts");
    agent.beginFile("b.test.ts", "tests/b.test.ts");
  });

  it("only apply to the tests of that file, inside of the hooks that a shared module registers", async () => {
    inFile("/project/setup.ts", () => hooksOf("setup"));
    inFile("a.test.ts", () => {
      testOf("a1");
      hooksOf("a");
    });
    inFile("b.test.ts", () => testOf("b1"));
    const { list } = await results();
    expect(list).toEqual(["a1: passed", "b1: passed"]);
    expect(log).toEqual([
      "setup beforeAll",
      "a beforeAll",
      ...["setup beforeEach", "a beforeEach", "a1", "a afterEach", "setup afterEach"],
      "a afterAll",
      ...["setup beforeEach", "b1", "setup afterEach"],
      "setup afterAll",
    ]);
  });

  it("run around the first and the last test of the file that runs, with those of other files in between", async () => {
    inFile("a.test.ts", () => {
      agent.beforeAll(() => void log.push("a beforeAll"));
      agent.afterAll(() => void log.push("a afterAll"));
      agent.it.skip("a0", noop);
      testOf("a1");
    });
    inFile("b.test.ts", () => {
      agent.beforeAll(() => void log.push("b beforeAll"));
      agent.afterAll(() => void log.push("b afterAll"));
      testOf("b1");
    });
    inFile("a.test.ts", () => {
      testOf("a2");
      agent.it.skip("a3", noop);
    });
    await results();
    expect(log).toEqual(["a beforeAll", "a1", "b beforeAll", "b1", "b afterAll", "a2", "a afterAll"]);
  });

  it("don't run when no test of the file runs", async () => {
    inFile("a.test.ts", () => {
      hooksOf("a");
      testOf("a1");
    });
    inFile("b.test.ts", () => testOf("b1"));
    const { list } = await results({ testNamePattern: "b1" });
    expect(list).toEqual(["a1: skipped", "b1: passed"]);
    expect(log).toEqual(["b1"]);
  });

  it("fail only their file when beforeAll or afterAll fails", async () => {
    inFile("a.test.ts", () => {
      agent.beforeAll(boom);
      agent.afterAll(() => {
        throw new Error("cleanup");
      });
      agent.describe("a1", () => {
        testOf("inner");
        agent.it.skip("skipped", noop);
      });
      testOf("a2");
    });
    inFile("b.test.ts", () => {
      agent.afterAll(boom);
      testOf("b1");
    });
    const { list, summary } = await results();
    expect(list).toEqual([
      "a1: failed",
      "a1 > inner: failed",
      "a1 > skipped: skipped",
      "a2: failed",
      "b1: passed",
      "afterAll hook of tests/b.test.ts: failed",
    ]);
    expect(log).toEqual(["b1"]);
    const errors = summary.testSuitesResults.map((suite) => suite.testResult?.error?.message);
    expect(errors).toEqual(["boom\n\nAn afterAll hook failed too: cleanup", "boom\n\nAn afterAll hook failed too: cleanup", undefined, "boom"]);
    expect(countsOf(summary)).toEqual({ passed: 1, failed: 3, skipped: 1 });
  });

  it("apply to the file that is loading when the stack names an unknown test file", async () => {
    inFile("unknown.test.ts", () => {
      hooksOf("b");
      testOf("b1");
    });
    inFile("a.test.ts", () => testOf("a1"));
    await results();
    expect(log).toEqual(["b beforeAll", "b beforeEach", "b1", "b afterEach", "b afterAll", "a1"]);
  });

  it("find their file in a folder with spaces and umlauts, which source maps percent-encode", async () => {
    agent.beginFile("../../my täst/ü 1.test.ts", "my täst/ü 1.test.ts");
    agent.beginFile("last.test.ts", "last.test.ts");
    inFile("../../my t%C3%A4st/%C3%BC 1.test.ts", () => {
      hooksOf("ü");
      testOf("ü1");
    });
    inFile("last.test.ts", () => testOf("last"));
    const { summary } = await results();
    expect(log).toEqual(["ü beforeAll", "ü beforeEach", "ü1", "ü afterEach", "ü afterAll", "last"]);
    expect(summary.testSuitesResults[0].testResult?.location).toEqual({ file: "../../my täst/ü 1.test.ts", line: 3, column: 4 });
  });

  it("find their file through many functions of a helper", async () => {
    const callThroughHelpers = new Function("call", "const go = (n) => (n === 0 ? call() : go(n - 1)); go(50);") as (call: () => void) => void;
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 10;
    try {
      callThroughHelpers(agent.it.bind(undefined, "deep", noop));
      expect(Error.stackTraceLimit).toBe(10);
    } finally {
      Error.stackTraceLimit = limit;
    }
    expect((await results()).summary.testSuitesResults[0].testResult?.location?.file).toMatch(/registry\.test\.ts$/);
  });

  it("have a location when they start, as they have no test", async () => {
    inFile("a.test.ts", () => {
      agent.beforeAll(noop);
      testOf("a1");
    });
    const { messages } = await results();
    expect(messages.find((message) => message.type === "step-started")).toEqual({
      type: "step-started",
      path: [],
      step: "beforeAll",
      timeoutMs: 5000,
      location: { file: "a.test.ts", line: 3, column: 4 },
    });
  });
});

describe("counts and statuses", () => {
  it("fail each test below a failed describe() that isn't skipped, at its place in the tree", async () => {
    agent.describe("outer", () => {
      agent.beforeAll(boom);
      agent.it("first", noop);
      agent.it.skip("skipped", noop);
      agent.describe("nested", () => {
        agent.it("second", noop);
        agent.describe.skip("off", () => agent.it("third", noop));
        agent.describe("threw", () => {
          agent.it("fourth", noop);
          throw new Error("other");
        });
      });
    });
    const { list, summary, messages } = await results();
    expect(list).toEqual([
      "outer: failed",
      "outer > first: failed",
      "outer > skipped: skipped",
      "outer > nested: failed",
      "outer > nested > second: failed",
      "outer > nested > off: skipped",
      "outer > nested > off > third: skipped",
      "outer > nested > threw: failed",
      "outer > nested > threw > fourth: failed",
    ]);
    expect(countsOf(summary)).toEqual({ passed: 0, failed: 3, skipped: 2 });
    const nested = summary.testSuitesResults[0].testResult?.children?.[2].children;
    expect(nested?.[0].error?.message).toBe('parent suite "outer" failed before this test could run');
    expect(nested?.[2].error?.message).toBe("other");
    expect(nested?.[2].children?.[0].error?.message).toBe('parent suite "threw" failed before this test could run');
    expect(messages[0]).toEqual({ type: "run-started", suites: [{ name: "outer", tests: 5, skipped: 2 }] });
  });

  it("count a failed describe() once when all tests below it are skipped", async () => {
    agent.describe("suite", () => {
      agent.it.skip("skipped", noop);
      boom();
    });
    expect(countsOf((await results()).summary)).toEqual({ passed: 0, failed: 1, skipped: 1 });
  });

  it("skip a describe() whose tests are all skipped, without its hooks or those around the run", async () => {
    const hook = jest.fn(boom);
    for (const kind of ["beforeAll", "beforeEach", "afterEach", "afterAll"] as const) agent[kind](hook);
    agent.describe("suite", () => {
      agent.beforeAll(hook);
      agent.afterAll(hook);
      agent.it.skip("one", noop);
      agent.describe("inner", () => {
        agent.beforeAll(hook);
        agent.it.skip("two", noop);
      });
    });
    const { list, summary } = await results();
    expect(list).toEqual(["suite: skipped", "suite > one: skipped", "suite > inner: skipped", "suite > inner > two: skipped"]);
    expect(countsOf(summary)).toEqual({ passed: 0, failed: 0, skipped: 2 });
    expect(hook).not.toHaveBeenCalled();
  });

  it("fail every test when a hook around the whole run fails", async () => {
    agent.beforeAll(boom);
    agent.describe("suite", () => {
      agent.it("one", noop);
      agent.it("two", noop);
      agent.it.skip("skipped", noop);
    });
    agent.it("three", noop);
    agent.describe.skip("off", () => agent.it("four", noop));
    const { list, summary } = await results();
    expect(list).toEqual([
      "suite: failed",
      "suite > one: failed",
      "suite > two: failed",
      "suite > skipped: skipped",
      "three: failed",
      "off: skipped",
      "off > four: skipped",
    ]);
    expect(countsOf(summary)).toEqual({ passed: 0, failed: 3, skipped: 2 });
  });

  it("report a failed afterAll of the whole run as a suite, also in the messages", async () => {
    agent.afterAll(boom);
    agent.it("test", noop);
    expect((await results()).list).toEqual(["test: passed", "afterAll hook: failed"]);
  });
});

describe("several failures of one test", () => {
  it("are all told, the one of the test first", async () => {
    agent.describe("suite", () => {
      agent.afterEach(() => {
        throw new Error("cleanup");
      });
      agent.afterEach(() => {
        throw { code: 5 };
      });
      agent.it("test", boom);
      agent.it("compares", () => expectInAgent(1).toBe(2));
      agent.it("passes", noop);
    });
    const { summary } = await results();
    const hooks = "cleanup\n\nAnother afterEach hook failed too: {\n  code: 5,\n}";
    expect(childErrors(summary)).toEqual([
      `boom\n\nAn afterEach hook failed too: ${hooks}`,
      `Expected 1 to be 2\n\nAn afterEach hook failed too: ${hooks}`,
      hooks,
    ]);
    const [first, compared] = summary.testSuitesResults[0].testResult!.children!;
    expect(first.error?.stack).toMatch(/^ +at [^]+\nAn afterEach hook:\n +at /);
    expect(first.error?.stack).not.toMatch(/boom\n|cleanup/);
    expect(compared.error).toMatchObject({ matcher: "toBe", expected: "2", actual: "1" });
  });
});
