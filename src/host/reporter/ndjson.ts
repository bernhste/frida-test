import { StringDecoder } from "node:string_decoder";
import type { RunSummary } from "../protocol.js";
import type { RunEvent } from "../runner.js";
import { escapeControlCharsDeep } from "../sanitize.js";

export type NdjsonRecord =
  | { type: "run-start" }
  | { type: "plan" | "suite-start" | "test-start" | "output"; [field: string]: unknown }
  | { type: "test"; suite: string; path: string[]; [field: string]: unknown }
  | { type: "suite"; name: string; status: string; result?: unknown }
  | { type: "target-output"; pid: number; fd: number; text: string }
  | ({ type: "run-end" } & Omit<RunSummary, "testSuitesResults">)
  | { type: "error"; message: string };

export class NdjsonReporter {
  private readonly decoders = new Map<string, { pid: number; fd: number; decoder: StringDecoder }>();

  constructor(private readonly write: (line: string) => void = (line) => process.stdout.write(line)) {}

  record(record: NdjsonRecord): void {
    this.write(`${JSON.stringify(escapeControlCharsDeep(record))}\n`);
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
    this.flushTargetOutput();
    const { testSuitesResults: _suites, ...counts } = summary;
    this.record({ type: "run-end", ...counts });
  }

  error(error: unknown): void {
    this.flushTargetOutput();
    this.record({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }

  targetOutput(pid: number, fd: number, data: Buffer): void {
    const key = `${pid}:${fd}`;
    const { decoder } = this.decoders.get(key) ?? { decoder: new StringDecoder("utf8") };
    this.decoders.set(key, { pid, fd, decoder });
    // Frida signals EOF with an empty buffer.
    const text = data.length === 0 ? decoder.end() : decoder.write(data);
    if (text !== "") this.record({ type: "target-output", pid, fd, text });
  }

  // A program that is still running or was killed doesn't end its streams.
  private flushTargetOutput(): void {
    for (const { pid, fd } of this.decoders.values()) this.targetOutput(pid, fd, Buffer.alloc(0));
    this.decoders.clear();
  }
}
