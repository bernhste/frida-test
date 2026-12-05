import type { RunSummary } from "../protocol.js";
import type { RunEvent } from "../runner.js";

/**
 * `--reporter ndjson`: one JSON object per line on stdout, as the run happens, for tools (editor integrations, CI
 * annotations) that follow a run live. Every record has a `type`:
 *
 * - `run-start`: a run begins (once per run; again for every re-run in `--watch` mode).
 * - `plan`: the agent's suites and how many tests each has (with `--isolate`, once per test file).
 * - `suite-start`, `test-start`: a suite or test begins.
 * - `output`: a line the agent logged, with the suite, test path, step and location of what was running, if anything.
 * - `target-output`: a line a spawned program wrote to stdout (`fd` 1) or stderr (`fd` 2).
 * - `test`: a test's result: `suite`, `path`, and the fields of its result (`name`, `status`, `durationMs`, and `error`,
 *   `failureReason`, `location`, `output` where they apply). One per test, including skipped ones and the tests an
 *   aborted run never reached.
 * - `suite`: a suite's result, with its whole result tree in `result`.
 * - `run-end`: the run's counts (`total`, `passed`, `failed`, `skipped`, `durationMs`, and `incomplete` and `aborted`
 *   for an aborted run).
 * - `error`: the run failed as a whole (the agent did not load, the target could not be attached, `-t` was hit).
 */
export type NdjsonRecord =
  | { type: "run-start" }
  | { type: "plan" | "suite-start" | "test-start" | "output"; [field: string]: unknown }
  | { type: "test"; suite: string; path: string[]; [field: string]: unknown }
  | { type: "suite"; name: string; status: string; result?: unknown }
  | { type: "target-output"; pid: number; fd: number; text: string }
  | ({ type: "run-end" } & Omit<RunSummary, "testSuitesResults">)
  | { type: "error"; message: string };

export class NdjsonReporter {
  constructor(private readonly write: (line: string) => void = (line) => process.stdout.write(line)) {}

  record(record: NdjsonRecord): void {
    this.write(`${JSON.stringify(record)}\n`);
  }

  runStart(): void {
    this.record({ type: "run-start" });
  }

  event(event: RunEvent): void {
    switch (event.type) {
      case "test": {
        const { children: _children, ...result } = event.result;
        this.record({ type: "test", suite: event.suite, path: event.path, ...result });
        break;
      }
      case "suite":
        this.record({
          type: "suite",
          name: event.result.name,
          status: event.result.status,
          ...(event.result.testResult !== undefined && { result: event.result.testResult }),
        });
        break;
      default:
        this.record(event);
    }
  }

  runEnd(summary: RunSummary): void {
    const { testSuitesResults: _suites, ...counts } = summary;
    this.record({ type: "run-end", ...counts });
  }

  error(error: unknown): void {
    this.record({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }

  targetOutput(pid: number, fd: number, data: Buffer): void {
    // Frida reports the end of a stream as an empty chunk.
    if (data.length === 0) return;
    this.record({ type: "target-output", pid, fd, text: data.toString("utf8") });
  }
}
