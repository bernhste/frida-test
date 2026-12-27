import type { Device } from "frida";
import path from "node:path";
import { bundleAgent, type BundleAgentOptions } from "./bundler.js";
import { letSignalsArrive } from "./interruption.js";
import { logger } from "./logger.js";
import type { RunSummary } from "./protocol.js";
import { printTestSuiteResult } from "./reporter/console.js";
import { failedFileSummary, mergeRunSummaries, notRunFileSummary } from "./run-summary.js";
import { TestRunner, type TestRunnerOptions } from "./runner.js";
import { settlesWithin, untilAborted, type StartGuard } from "./start-limit.js";
import { resolveTarget, type SpawnSettings, type TargetDef } from "./target.js";

// Longer than what a target needs at most that is still being spawned, or whose agent can't be unloaded.
const STOP_TIMEOUT_MS = 15_000;

export interface IsolatedRunOptions {
  device: Device;
  target: TargetDef;
  spawn: SpawnSettings;
  testSuitePaths: string[];
  bundle: BundleAgentOptions;
  runner: TestRunnerOptions;
  verbose: boolean;
  limitStart: (signal: AbortSignal) => StartGuard;
  waitBeforeTests: (signal: AbortSignal) => Promise<void>;
}

interface Compilation {
  suitePath: string;
  bundle: Promise<string>;
  output: string[];
}

// Runs each test file in a target of its own, which is killed afterwards.
export class IsolatedRun {
  private current?: TestRunner;
  private compilation?: Compilation;
  private running: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: IsolatedRunOptions) {}

  run(timeLimit: AbortSignal, interruption: AbortSignal): Promise<RunSummary> {
    const run = this.runFiles(timeLimit, interruption);
    this.running = run.finally(() => this.compilation?.bundle).catch(() => {});
    return run;
  }

  // An interrupted run still goes on: only once it is over, nothing is left of a target that it spawns or kills, or of a file that it compiles.
  async stop(): Promise<void> {
    await settlesWithin(Promise.allSettled([this.disposeCurrent(), this.running]), STOP_TIMEOUT_MS);
  }

  private async runFiles(timeLimit: AbortSignal, interruption: AbortSignal): Promise<RunSummary> {
    const summaries: RunSummary[] = [];
    for (const suitePath of this.options.testSuitePaths) {
      interruption.throwIfAborted();
      const name = path.relative(process.cwd(), suitePath) || suitePath;
      const start = Date.now();
      try {
        summaries.push(await this.runFile(name, suitePath, timeLimit, interruption));
      } catch (error) {
        await letSignalsArrive();
        interruption.throwIfAborted();
        const summary = timeLimit.aborted ? notRunFileSummary(name, timeLimit.reason as Error) : failedFileSummary(name, error, Date.now() - start);
        this.report(name, summary);
        summaries.push(summary);
      } finally {
        await this.disposeCurrent();
      }
    }
    const summary = mergeRunSummaries(summaries);
    // The time limit ended all of the run, an earlier crash only its own file.
    const timedOut = timeLimit.aborted ? summaries.find(({ aborted }) => aborted?.message === (timeLimit.reason as Error).message) : undefined;
    return timedOut === undefined ? summary : { ...summary, aborted: timedOut.aborted };
  }

  private async runFile(name: string, suitePath: string, timeLimit: AbortSignal, interruption: AbortSignal): Promise<RunSummary> {
    const { device, target: targetDef, spawn, testSuitePaths, runner: runnerOptions, verbose, limitStart, waitBeforeTests } = this.options;
    const signal = AbortSignal.any([timeLimit, interruption]);
    signal.throwIfAborted();
    logger.info(`Running ${name} in a fresh target process...`);
    const compilation = this.compile(suitePath);
    const bundle = await compilation.bundle.finally(() => compilation.output.forEach((text) => process.stderr.write(text)));
    const start = limitStart(signal);
    await letSignalsArrive();
    signal.throwIfAborted();
    const nextPath = testSuitePaths[testSuitePaths.indexOf(suitePath) + 1];
    if (nextPath !== undefined) this.compile(nextPath);
    const target = await resolveTarget(device, targetDef, spawn, start);
    const runner = new TestRunner(device, target, bundle, verbose, runnerOptions);
    this.current = runner;
    await runner.initialize(bundle, start);
    await waitBeforeTests(signal);
    return await untilAborted(runner.runTests(timeLimit), interruption);
  }

  // A file compiles while the one before it runs. What the compiler says about it is printed when it is its turn.
  private compile(suitePath: string): Compilation {
    if (this.compilation?.suitePath === suitePath) return this.compilation;
    const output: string[] = [];
    const bundle = bundleAgent([suitePath], { ...this.options.bundle, printCompilerOutput: (text) => output.push(text) });
    bundle.catch(() => {});
    this.compilation = { suitePath, bundle, output };
    return this.compilation;
  }

  private report(name: string, { testSuitesResults: [suite] }: RunSummary): void {
    const { onEvent, printSuite = printTestSuiteResult } = this.options.runner;
    printSuite(suite);
    if (suite.testResult !== undefined) onEvent?.({ type: "test", suite: name, path: [name], result: suite.testResult });
    onEvent?.({ type: "suite", result: suite });
  }

  private async disposeCurrent(): Promise<void> {
    const { current } = this;
    this.current = undefined;
    await current?.dispose({ kill: true });
  }
}
