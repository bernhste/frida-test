import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { prepareReportPath } from "../../src/host/reporter/json.js";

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
