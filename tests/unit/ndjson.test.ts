import { describe, expect, it } from "@jest/globals";
import { NdjsonReporter } from "../../src/host/reporter/ndjson.js";

function reporter() {
  const lines: string[] = [];
  const ndjson = new NdjsonReporter((line) => lines.push(line));
  const records = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { ndjson, lines, records };
}

describe("NdjsonReporter", () => {
  it("writes one JSON object per line", () => {
    const { ndjson, lines } = reporter();
    ndjson.runStart();
    ndjson.event({ type: "output", level: "info", text: "a\nb" });
    expect(lines).toEqual(['{"type":"run-start"}\n', '{"type":"output","level":"info","text":"a\\nb"}\n']);
  });

  it("flattens a test's result into its record, and puts a suite's tree under `result`", () => {
    const { ndjson, records } = reporter();
    const result = {
      name: "t",
      status: "failed" as const,
      durationMs: 3,
      error: { message: "boom" },
      location: { file: "a.test.ts", line: 2, column: 3 },
    };
    ndjson.event({ type: "test", suite: "s", path: ["s", "t"], result });
    ndjson.event({
      type: "suite",
      result: { name: "s", status: "failed", testResult: { name: "s", status: "failed", durationMs: 3, children: [result] } },
    });
    expect(records()).toEqual([
      { type: "test", suite: "s", path: ["s", "t"], ...result },
      { type: "suite", name: "s", status: "failed", result: { name: "s", status: "failed", durationMs: 3, children: [result] } },
    ]);
  });

  it("ends a run with its counts but not its results, which were already streamed", () => {
    const { ndjson, records } = reporter();
    ndjson.runEnd({
      total: 2,
      passed: 1,
      failed: 1,
      skipped: 0,
      durationMs: 9,
      testSuitesResults: [{ name: "s", status: "failed" }],
      incomplete: 1,
      aborted: { reason: "crashed", message: "gone" },
    });
    expect(records()).toEqual([
      { type: "run-end", total: 2, passed: 1, failed: 1, skipped: 0, durationMs: 9, incomplete: 1, aborted: { reason: "crashed", message: "gone" } },
    ]);
  });

  it("reports errors and a spawned program's output, skipping the empty chunk that ends a stream", () => {
    const { ndjson, records } = reporter();
    ndjson.error(new Error("could not attach"));
    ndjson.targetOutput(7, 2, Buffer.from("oops\n"));
    ndjson.targetOutput(7, 2, Buffer.alloc(0));
    expect(records()).toEqual([
      { type: "error", message: "could not attach" },
      { type: "target-output", pid: 7, fd: 2, text: "oops\n" },
    ]);
  });
});
