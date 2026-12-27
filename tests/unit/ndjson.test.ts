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

  it("keeps a character whole that is split over two chunks, for each process and stream", () => {
    const { ndjson, records } = reporter();
    const euro = Buffer.from("\u20ac");
    ndjson.targetOutput(7, 1, Buffer.concat([Buffer.from("a"), euro.subarray(0, 1)]));
    ndjson.targetOutput(7, 2, Buffer.from("err"));
    ndjson.targetOutput(8, 1, Buffer.from("other"));
    ndjson.targetOutput(7, 1, euro.subarray(1, 2));
    ndjson.targetOutput(7, 1, Buffer.concat([euro.subarray(2), Buffer.from("b")]));
    expect(records()).toEqual([
      { type: "target-output", pid: 7, fd: 1, text: "a" },
      { type: "target-output", pid: 7, fd: 2, text: "err" },
      { type: "target-output", pid: 8, fd: 1, text: "other" },
      { type: "target-output", pid: 7, fd: 1, text: "\u20acb" },
    ]);
  });

  it("reports an incomplete character when its stream ends, and starts a new stream without it", () => {
    const { ndjson, records } = reporter();
    ndjson.targetOutput(7, 1, Buffer.from([0x61, 0xe2]));
    ndjson.targetOutput(7, 1, Buffer.alloc(0));
    ndjson.targetOutput(7, 1, Buffer.from("b"));
    expect(records().map((r) => r.text)).toEqual(["a", "\ufffd", "b"]);
  });

  it("writes an incomplete character of a stream that is still open before the record that ends the run", () => {
    for (const end of ["runEnd", "error"] as const) {
      const { ndjson, records } = reporter();
      ndjson.targetOutput(7, 1, Buffer.from([0x61, 0xe2]));
      ndjson.targetOutput(8, 2, Buffer.from("whole"));
      if (end === "runEnd") ndjson.runEnd({ total: 1, passed: 1, failed: 0, skipped: 0, durationMs: 0, testSuitesResults: [] });
      else ndjson.error(new Error("x"));
      expect(records().map((r) => [r.type, r.pid, r.text])).toEqual([
        ["target-output", 7, "a"],
        ["target-output", 8, "whole"],
        ["target-output", 7, "\ufffd"],
        [end === "runEnd" ? "run-end" : "error", undefined, undefined],
      ]);
    }
  });

  it("escapes control characters in every record", () => {
    const { ndjson, records } = reporter();
    ndjson.error(new Error("no \u001b[2J\u202e"));
    ndjson.targetOutput(7, 1, Buffer.from("\u001b]0;title\u0007\u009b31m\u202e\ttext\n"));
    ndjson.event({ type: "suite", result: { name: "t/\u001b[31m.test.ts", status: "failed" } });
    expect(records()).toEqual([
      { type: "error", message: "no \\u001b[2J\\u202e" },
      { type: "target-output", pid: 7, fd: 1, text: "\\u001b]0;title\\u0007\\u009b31m\\u202e\ttext\n" },
      { type: "suite", name: "t/\\u001b[31m.test.ts", status: "failed" },
    ]);
  });
});
