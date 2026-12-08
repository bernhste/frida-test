import type { RunSummary } from "../protocol.js";
import type { RunEvent } from "../runner.js";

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
    // Frida signals EOF with an empty buffer.
    if (data.length === 0) return;
    this.record({ type: "target-output", pid, fd, text: data.toString("utf8") });
  }
}
