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
  synthesizedSuites: TestSuiteResult[];
}

const STEP_LABEL: Record<StepKind, string> = {
  test: "the test",
  beforeEach: "a beforeEach hook",
  afterEach: "an afterEach hook",
  beforeAll: "a beforeAll hook",
  afterAll: "an afterAll hook",
};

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

    // Represent a crashed/blocked root hook as a synthetic suite, matching root afterAll failures.
    if (step !== undefined && step.suite === undefined) {
      const name = `${step.step} hook`;
      synthesizedSuites.push({ name, status: "failed", testResult: failedResult(name) });
      counts = add(counts, { total: 1, passed: 0, failed: 1, skipped: 0 });
    }

    // Suites run in the order of the plan, and several can have the same name.
    const unfinished = [...this.plan];
    const takePlanned = (name: string): PlannedSuite | undefined => {
      const index = unfinished.findIndex((suite) => suite.name === name);
      return index === -1 ? undefined : unfinished.splice(index, 1)[0];
    };
    for (const suite of this.finishedSuites) takePlanned(suite.name);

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

      const planned = takePlanned(suiteName)?.tests ?? 0;
      const notRun = Math.max(0, planned - testsAccountedFor);
      const testResult = buildTree(suiteName, leaves);
      counts = add(counts, countResult(testResult));
      if (notRun > 0) {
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
    }

    for (const suite of unfinished) {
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

    // Aborted before run-started arrived (e.g. during describe collection), or after the last test.
    if (counts.failed === 0) {
      const started = this.plan.length > 0 || synthesizedSuites.length > 0 || this.finishedSuites.length > 0;
      const name = started ? "(run did not finish)" : "(run did not start)";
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

export function countResult(result: TestResult): Counts {
  if (result.children === undefined) return statusCount(result.status);
  if (result.children.length === 0) return result.status === "failed" ? statusCount("failed") : { total: 0, passed: 0, failed: 0, skipped: 0 };
  return result.children.reduce<Counts>((counts, child) => add(counts, countResult(child)), { total: 0, passed: 0, failed: 0, skipped: 0 });
}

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
  // An aborted suite is always failed, even if all completed children passed.
  root.status = "failed";
  return root;
}

function setDescribeStatus(node: TestResult): TestStatus {
  if (node.children === undefined) return node.status;
  const statuses = node.children.map(setDescribeStatus);
  node.status = statuses.includes("failed") ? "failed" : statuses.length > 0 && statuses.every((s) => s === "skipped") ? "skipped" : "passed";
  return node.status;
}
