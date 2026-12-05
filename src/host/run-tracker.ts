import type { AgentMessage, PlannedSuite, RunAbort, RunSummary, StepKind, TestResult, TestStatus, TestSuiteResult } from "./protocol.js";

type StepStarted = Extract<AgentMessage, { type: "step-started" }>;

interface Counts {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
}

export interface AbortedRun {
  summary: RunSummary;
  /** Suite results the host made up for the suites the agent never finished, in run order. */
  synthesizedSuites: TestSuiteResult[];
}

const STEP_LABEL: Record<StepKind, string> = {
  test: "the test",
  beforeEach: "a beforeEach hook",
  afterEach: "an afterEach hook",
  beforeAll: "a beforeAll hook",
  afterAll: "an afterAll hook",
};

/**
 * Follows a run through the agent's messages, so that when the run is cut short (the target crashed, or the agent's
 * thread stopped responding) the host can still report what ran, which step was running, and what never ran.
 */
export class RunTracker {
  private readonly startedAt: number;
  private plan: PlannedSuite[] = [];
  private readonly finishedSuites: TestSuiteResult[] = [];
  private currentSuite: string | undefined;
  private finishedTests: { path: string[]; result: TestResult }[] = [];
  private step: StepStarted | undefined;

  constructor(private readonly now: () => number = Date.now) {
    this.startedAt = now();
  }

  /** The step the agent announced last, until the test it belongs to (or its suite) finishes. */
  get currentStep(): StepStarted | undefined {
    return this.step;
  }

  onMessage(message: AgentMessage): void {
    switch (message.type) {
      case "run-started":
        this.plan = message.suites;
        break;
      case "test-suite-started":
        this.currentSuite = message.name;
        this.finishedTests = [];
        this.step = undefined;
        break;
      case "step-started":
        this.step = message;
        break;
      case "test-finished":
        this.finishedTests.push({ path: message.path, result: message.result });
        this.step = undefined;
        break;
      case "test-suite-finished":
        this.finishedSuites.push(message.result);
        this.currentSuite = undefined;
        this.finishedTests = [];
        this.step = undefined;
        break;
      case "run-finished":
        this.step = undefined;
        break;
    }
  }

  /** Builds the summary of a run that ended with `abort`, marking the running step failed and everything after it incomplete. */
  abort(abort: RunAbort): AbortedRun {
    let counts: Counts = { total: 0, passed: 0, failed: 0, skipped: 0 };
    let incomplete = 0;
    const synthesizedSuites: TestSuiteResult[] = [];

    for (const suite of this.finishedSuites) {
      counts = add(counts, suite.testResult ? countResult(suite.testResult) : statusCount(suite.status));
    }

    const step = this.step;
    const failedResult = (name: string): TestResult => ({
      name,
      status: "failed",
      durationMs: 0,
      failureReason: abort.reason,
      error: { message: step ? `${abort.message} (while running ${STEP_LABEL[step.step]})` : abort.message },
      ...(step?.location !== undefined && { location: step.location }),
    });

    // A root-level hook was running: report it as a suite of its own, the way the agent reports a failing root afterAll.
    if (step !== undefined && step.suite === undefined) {
      const name = `${step.step} hook`;
      synthesizedSuites.push({ name, status: "failed", testResult: failedResult(name) });
      counts = add(counts, { total: 1, passed: 0, failed: 1, skipped: 0 });
    }

    const finishedNames = new Set(this.finishedSuites.map((suite) => suite.name));
    let currentHandled = false;

    if (this.currentSuite !== undefined) {
      const suiteName = this.currentSuite;
      const leaves = this.finishedTests.map(({ path, result }) => ({ path, result }));
      let testsAccountedFor = leaves.length;

      if (step !== undefined && step.suite === suiteName) {
        if (step.step === "beforeAll" || step.step === "afterAll") {
          leaves.push({ path: [...step.path, `${step.step} hook`], result: failedResult(`${step.step} hook`) });
        } else {
          leaves.push({ path: step.path, result: failedResult(step.path[step.path.length - 1] ?? suiteName) });
          testsAccountedFor += 1;
        }
      }

      const planned = this.plan.find((suite) => suite.name === suiteName)?.tests ?? 0;
      const notRun = Math.max(0, planned - testsAccountedFor);
      const testResult = buildTree(suiteName, leaves);
      counts = add(counts, countResult(testResult));
      if (notRun > 0) {
        // Shown as one entry, but counted as the `notRun` tests it stands for.
        testResult.children?.push({
          name: `${notRun} test(s) not run`,
          status: "failed",
          durationMs: 0,
          failureReason: "incomplete",
          error: { message: `Not run: ${abort.message}` },
        });
        incomplete += notRun;
        counts = add(counts, { total: notRun, passed: 0, failed: notRun, skipped: 0 });
      }
      synthesizedSuites.push({ name: suiteName, status: "failed", testResult });
      currentHandled = true;
    }

    for (const suite of this.plan) {
      if (finishedNames.has(suite.name) || (currentHandled && suite.name === this.currentSuite)) continue;
      synthesizedSuites.push({
        name: suite.name,
        status: "failed",
        testResult: {
          name: suite.name,
          status: "failed",
          durationMs: 0,
          failureReason: "incomplete",
          error: { message: `Not run: ${abort.message}` },
        },
      });
      incomplete += suite.tests;
      counts = add(counts, { total: suite.tests, passed: 0, failed: suite.tests, skipped: 0 });
    }

    // Aborted before the agent even sent its plan (e.g. while collecting describe bodies): nothing else says the run failed.
    if (this.plan.length === 0 && synthesizedSuites.length === 0 && this.finishedSuites.length === 0) {
      const name = "(run did not start)";
      synthesizedSuites.push({
        name,
        status: "failed",
        testResult: { name, status: "failed", durationMs: 0, failureReason: abort.reason, error: { message: abort.message } },
      });
      counts = add(counts, { total: 1, passed: 0, failed: 1, skipped: 0 });
    }

    const summary: RunSummary = {
      ...counts,
      durationMs: this.now() - this.startedAt,
      testSuitesResults: [...this.finishedSuites, ...synthesizedSuites],
      incomplete,
      aborted: abort,
    };
    return { summary, synthesizedSuites };
  }
}

function add(a: Counts, b: Counts): Counts {
  return { total: a.total + b.total, passed: a.passed + b.passed, failed: a.failed + b.failed, skipped: a.skipped + b.skipped };
}

function statusCount(status: TestStatus): Counts {
  return { total: 1, passed: status === "passed" ? 1 : 0, failed: status === "failed" ? 1 : 0, skipped: status === "skipped" ? 1 : 0 };
}

/** Counts the leaves of a result tree. A describe without children counts only when it failed, as the agent does. */
export function countResult(result: TestResult): Counts {
  if (result.children === undefined) return statusCount(result.status);
  if (result.children.length === 0) return result.status === "failed" ? statusCount("failed") : { total: 0, passed: 0, failed: 0, skipped: 0 };
  return result.children.reduce<Counts>((counts, child) => add(counts, countResult(child)), { total: 0, passed: 0, failed: 0, skipped: 0 });
}

/**
 * Rebuilds a suite's result tree from the leaves the host knows about. `path[0]` is the suite's top-level node; a
 * single-element path is a top-level `it`, which is the whole tree.
 */
function buildTree(suiteName: string, leaves: { path: string[]; result: TestResult }[]): TestResult {
  const topLevelLeaf = leaves.find(({ path }) => path.length === 1);
  if (topLevelLeaf) return topLevelLeaf.result;

  const root: TestResult = { name: suiteName, status: "failed", durationMs: 0, children: [] };
  for (const { path, result } of leaves) {
    let parent = root;
    for (const name of path.slice(1, -1)) {
      let next = parent.children!.find((child) => child.name === name && child.children !== undefined);
      if (!next) {
        next = { name, status: "passed", durationMs: 0, children: [] };
        parent.children!.push(next);
      }
      parent = next;
    }
    parent.children!.push(result);
  }
  setDescribeStatus(root);
  // The suite was cut short, so it failed even if everything that finished in it passed.
  root.status = "failed";
  return root;
}

function setDescribeStatus(node: TestResult): TestStatus {
  if (node.children === undefined) return node.status;
  const statuses = node.children.map(setDescribeStatus);
  node.status = statuses.includes("failed") ? "failed" : statuses.length > 0 && statuses.every((s) => s === "skipped") ? "skipped" : "passed";
  return node.status;
}
