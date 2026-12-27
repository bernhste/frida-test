import type { AgentMessage, PlannedSuite, RunAbort, RunSummary, StepKind, TestResult, TestStatus, TestSuiteResult } from "./protocol.js";
import { addCounts, countResult, countStatus, countSuites, type Leaf } from "./result-tree.js";

export type StepStarted = Extract<AgentMessage, { type: "step-started" }>;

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
  private plan: PlannedSuite[] | undefined;
  private readonly finishedSuites: TestSuiteResult[] = [];
  private currentSuite: string | undefined;
  private finishedTests: Leaf[] = [];
  private step: StepStarted | undefined;

  constructor(private readonly now: () => number = Date.now) {
    this.startedAt = now();
  }

  get currentStep(): StepStarted | undefined {
    return this.step;
  }

  get hasStarted(): boolean {
    return this.plan !== undefined;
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
        // A copy, as abort() adds what the host recorded, which the result of the message gets on its own.
        this.finishedTests.push({ path: message.path, result: { ...message.result } });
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

  // attachRecorded adds what the host itself recorded for a suite, before the suite is counted.
  abort(abort: RunAbort, attachRecorded: (suite: TestSuiteResult) => void = () => {}): AbortedRun {
    let counts = countSuites(this.finishedSuites);
    let incomplete = 0;
    const synthesizedSuites: TestSuiteResult[] = [];
    const addSuite = (testResult: TestResult): void => {
      const suite: TestSuiteResult = { name: testResult.name, status: testResult.status, testResult };
      attachRecorded(suite);
      synthesizedSuites.push(suite);
    };

    const step = this.step;
    const failedResult = (name: string): TestResult => ({
      name,
      status: "failed",
      durationMs: 0,
      failureReason: abort.reason,
      error: { message: step ? `${abort.message} (while running ${STEP_LABEL[step.step]})` : abort.message },
      ...(step?.location !== undefined && { location: step.location }),
    });
    const notRunResult = (name: string): TestResult => ({
      name,
      status: "failed",
      durationMs: 0,
      failureReason: "incomplete",
      error: { message: `Not run: ${abort.message}` },
    });

    // Represent a crashed/blocked root hook as a synthetic suite, matching root afterAll failures.
    if (step !== undefined && step.suite === undefined) {
      addSuite(failedResult(`${step.step} hook`));
      counts = addCounts(counts, countStatus("failed"));
    }

    // Suites run in the order of the plan, and several can have the same name.
    const unfinished = [...(this.plan ?? [])];
    const takePlanned = (name: string): PlannedSuite | undefined => {
      const index = unfinished.findIndex((suite) => suite.name === name);
      return index === -1 ? undefined : unfinished.splice(index, 1)[0];
    };
    for (const suite of this.finishedSuites) takePlanned(suite.name);

    if (this.currentSuite !== undefined) {
      const suiteName = this.currentSuite;
      const leaves = [...this.finishedTests];
      let testsAccountedFor = leaves.length;

      if (step !== undefined && step.suite === suiteName) {
        if (step.step === "beforeAll" || step.step === "afterAll") {
          leaves.push({ path: [...step.path, `${step.step} hook`], result: failedResult(`${step.step} hook`) });
        } else {
          leaves.push({ path: step.path, result: failedResult(step.path[step.path.length - 1] ?? suiteName) });
          testsAccountedFor += 1;
        }
      }

      const { tests = 0, skipped = 0 } = takePlanned(suiteName) ?? {};
      const left = Math.max(0, tests - testsAccountedFor);
      const skippedLeft = Math.min(left, Math.max(0, skipped - this.finishedTests.filter(({ result }) => result.status === "skipped").length));
      const notRun = left - skippedLeft;
      const testResult = buildTree(suiteName, leaves);
      if (notRun > 0 && testResult.children !== undefined) {
        testResult.children.push(notRunResult(`${notRun} test(s) not run`));
        testResult.status = "failed";
      }
      addSuite(testResult);
      counts = addCounts(counts, countResult(testResult));
      // The tree has one entry for all tests that didn't run.
      if (notRun > 0) counts = addCounts(counts, countStatus("failed", testResult.children === undefined ? notRun : notRun - 1));
      counts = addCounts(counts, countStatus("skipped", skippedLeft));
      incomplete += notRun;
    }

    for (const { name, tests, skipped = 0 } of unfinished) {
      const skippedTests = Math.min(tests, skipped);
      const notRun = tests - skippedTests;
      addSuite(tests > 0 && notRun === 0 ? { name, status: "skipped", durationMs: 0 } : notRunResult(name));
      counts = addCounts(counts, addCounts(countStatus("failed", notRun), countStatus("skipped", skippedTests)));
      incomplete += notRun;
    }

    // Aborted before run-started arrived (e.g. during describe collection), or after the last test.
    if (counts.failed === 0) {
      addSuite({
        name: this.hasStarted ? "(run did not finish)" : "(run did not start)",
        status: "failed",
        durationMs: 0,
        failureReason: abort.reason,
        error: { message: abort.message },
      });
      counts = addCounts(counts, countStatus("failed"));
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

function buildTree(suiteName: string, leaves: Leaf[]): TestResult {
  const topLevelLeaf = leaves.find(({ path }) => path.length === 1);
  if (topLevelLeaf) return topLevelLeaf.result;

  const root: TestResult = { name: suiteName, status: "passed", durationMs: 0, children: [] };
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
  return root;
}

function setDescribeStatus(node: TestResult): TestStatus {
  if (node.children === undefined) return node.status;
  const statuses = node.children.map(setDescribeStatus);
  node.status = statuses.includes("failed") ? "failed" : statuses.length > 0 && statuses.every((s) => s === "skipped") ? "skipped" : "passed";
  return node.status;
}
