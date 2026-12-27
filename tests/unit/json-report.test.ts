import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { prepareReportPath, removeEarlierReport, writeRunSummaryJson } from "../../src/host/reporter/json.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "report-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("prepareReportPath", () => {
  it("creates the missing folders of the report", async () => {
    await prepareReportPath(path.join(root, "a", "b", "report.json"));
    expect(existsSync(path.join(root, "a", "b"))).toBe(true);
  });

  it("rejects a folder", async () => {
    await mkdir(path.join(root, "reports"));
    await expect(prepareReportPath(path.join(root, "reports"))).rejects.toThrow(/reports": it is a folder$/);
  });

  it("removes the report of an earlier run", async () => {
    const report = path.join(root, "report.json");
    await writeFile(report, "{}");
    await prepareReportPath(report);
    expect(existsSync(report)).toBe(false);
  });

  it("leaves a symbolic link, its target and a device alone", async () => {
    const target = path.join(root, "target.json");
    const link = path.join(root, "link.json");
    await writeFile(target, "keep");
    await symlink(target, link);
    await prepareReportPath(link);
    expect(await readFile(link, "utf8")).toBe("keep");
    await prepareReportPath("/dev/null");
    expect(existsSync("/dev/null")).toBe(true);
  });
});

describe("a report behind a symbolic link of the project that leads outside", () => {
  let project: string;
  let outside: string;
  const originalCwd = process.cwd();
  beforeEach(async () => {
    project = path.join(root, "project");
    outside = path.join(root, "outside");
    await mkdir(project);
    await mkdir(outside);
    await writeFile(path.join(project, "package.json"), "{}");
    await writeFile(path.join(outside, "report.json"), "keep");
    await symlink(outside, path.join(project, "reports"));
    process.chdir(project);
  });
  afterEach(() => process.chdir(originalCwd));

  it("is neither prepared, removed nor written", async () => {
    const summary = {} as Parameters<typeof writeRunSummaryJson>[0];
    await expect(prepareReportPath("reports/new/report.json")).rejects.toThrow(/reports" leads out of the project/);
    await expect(removeEarlierReport("reports/report.json")).rejects.toThrow(/leads out of the project/);
    await expect(writeRunSummaryJson(summary, "reports/report.json")).rejects.toThrow(/leads out of the project/);
    expect(await readdir(outside)).toEqual(["report.json"]);
    expect(await readFile(path.join(outside, "report.json"), "utf8")).toBe("keep");
  });
});
