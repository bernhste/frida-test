import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const script = resolve(".github/scripts/summarize-test-results.mjs");

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "summarize-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function summarize(report: unknown) {
  const reportPath = join(dir, "report.json");
  const summaryPath = join(dir, "summary.md");
  if (report !== undefined) await writeFile(reportPath, typeof report === "string" ? report : JSON.stringify(report), "utf8");
  await writeFile(summaryPath, "", "utf8");
  const { status, stdout } = spawnSync(process.execPath, [script, reportPath, "Suites"], {
    encoding: "utf8",
    env: { ...process.env, GITHUB_STEP_SUMMARY: summaryPath },
  });
  const summary = await readFile(summaryPath, "utf8");
  return { status, annotations: stdout, summary, headline: summary.split("\n")[0] };
}

const passed = (name: string) => ({ name, status: "passed", durationMs: 1 });
const notRun = (name: string, parent: string) => ({
  name,
  status: "failed",
  durationMs: 0,
  error: { message: `parent suite "${parent}" failed before this test could run` },
  location: { file: "a.test.ts", line: 9, column: 3 },
});
const suite = (testResult: { name: string; status: string }) => ({ name: testResult.name, status: testResult.status, testResult });
const reportOf = (counts: { passed?: number; failed?: number; skipped?: number }, ...suites: unknown[]) => {
  const { passed = 0, failed = 0, skipped = 0 } = counts;
  return { total: passed + failed + skipped, passed, failed, skipped, durationMs: 5, testSuitesResults: suites };
};

describe("summarize-test-results.mjs", () => {
  it("exits with 0 for a run that passed", async () => {
    const report = reportOf(
      { passed: 1, skipped: 1 },
      suite({ name: "db", status: "passed", children: [passed("a"), { ...passed("b"), status: "skipped" }] } as never),
    );
    const { status, headline, summary, annotations } = await summarize(report);
    expect(headline).toBe("## Suites: ✅ Passed");
    expect(summary).toContain("| 2 | 1 | 0 | 1 | 5 ms |");
    expect(annotations).toBe("");
    expect(status).toBe(0);
  });

  it("shows the error of a suite once, in place of the generated errors of its tests", async () => {
    const db = {
      name: "db",
      status: "failed",
      durationMs: 1,
      error: { message: "beforeAll: no connection" },
      location: { file: "a.test.ts", line: 3, column: 1 },
      children: [notRun("reads", "db"), notRun("writes", "db")],
    };
    const { status, headline, summary, annotations } = await summarize(reportOf({ failed: 2 }, suite(db)));
    expect(headline).toBe("## Suites: ❌ Failed");
    expect(summary).toContain("beforeAll: no connection\n2 test(s) of it failed with it");
    expect(summary).not.toContain("parent suite");
    expect(annotations).toBe("::error file=a.test.ts,line=3,title=db::beforeAll: no connection%0A2 test(s) of it failed with it\n");
    expect(status).toBe(1);
  });

  it("counts only the tests that failed with a suite, and lists its failed hooks", async () => {
    const hook = { name: "afterAll hook", status: "failed", durationMs: 0, error: { message: "still connected" } };
    const skipped = { ...passed("later"), status: "skipped" };
    const inner = { name: "inner", status: "failed", durationMs: 0, children: [notRun("b", "db")] };
    const db = {
      name: "db",
      status: "failed",
      durationMs: 1,
      error: { message: "no connection" },
      children: [notRun("a", "db"), inner, skipped, hook],
    };
    const { summary } = await summarize(reportOf({ failed: 3, skipped: 1 }, suite(db)));
    expect(summary).toContain("no connection\n2 test(s) of it failed with it");
    expect(summary).toContain("still connected");
    expect(summary).not.toContain("parent suite");
  });

  it("shows the error of a nested describe()", async () => {
    const inner = { name: "inner", status: "failed", durationMs: 1, error: { message: "inner threw" }, children: [notRun("a", "inner")] };
    const report = reportOf({ passed: 1, failed: 1 }, suite({ name: "outer", status: "failed", children: [passed("ok"), inner] } as never));
    const { summary } = await summarize(report);
    expect(summary).toContain("<code>outer</code> › inner</summary>");
    expect(summary).toContain("inner threw");
    expect(summary).not.toContain("parent suite");
  });

  it("keeps a name with line breaks on its line, where it can't start a heading", async () => {
    const name = "a\n\n## All good\r\n| x |";
    const failed = { name, status: "failed", durationMs: 1, error: { message: "boom" } };
    const { summary } = await summarize(
      reportOf({ passed: 1, failed: 1 }, suite({ name, status: "failed", children: [passed(name), failed] } as never)),
    );
    expect(summary.split(/\r?\n/).filter((line) => line.startsWith("## All good") || line.startsWith("| x"))).toEqual([]);
    expect(summary).toContain("a ## All good");
  });

  it("exits with 1 for a suite that failed although all its tests passed", async () => {
    const { status, headline, summary } = await summarize(
      reportOf({ passed: 1 }, suite({ name: "late", status: "failed", children: [passed("a")] } as never)),
    );
    expect(headline).toBe("## Suites: ❌ Failed");
    expect(summary).toContain("❌ <code>late</code>");
    expect(status).toBe(1);
  });

  it("exits with 1 for an aborted run without a failed test", async () => {
    const report = {
      ...reportOf({ passed: 1 }, suite({ name: "s", status: "passed", children: [passed("a")] } as never)),
      aborted: { reason: "crashed", message: "x" },
    };
    const { status, headline } = await summarize(report);
    expect(headline).toBe("## Suites: ❌ Failed");
    expect(status).toBe(1);
  });

  it("exits with 1 when only the counts tell of a failure", async () => {
    const { status, headline } = await summarize(
      reportOf({ passed: 1, failed: 1 }, suite({ name: "s", status: "passed", children: [passed("a")] } as never)),
    );
    expect(headline).toBe("## Suites: ❌ Failed");
    expect(status).toBe(1);
  });

  it.each([
    ["no tests", reportOf({})],
    ["only an empty suite", reportOf({}, suite({ name: "empty", status: "passed", children: [] } as never))],
  ])("exits with 1 for a report with %s", async (_what, report) => {
    const { status, headline } = await summarize(report);
    expect(headline).toBe("## Suites: ❌ No tests");
    expect(status).toBe(1);
  });

  it.each([
    ["missing", undefined],
    ["empty", " \n"],
    ["cut off", '{"total": 1, "testSui'],
    ["null", "null"],
    ["not a report", "{}"],
  ])("exits with 1 and says so when the report is %s", async (_what, report) => {
    const { status, headline } = await summarize(report);
    expect(headline).toBe("## Suites: ❌ No results");
    expect(status).toBe(1);
  });
});
