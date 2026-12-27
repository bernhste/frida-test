import { lstat, mkdir, rm, stat, truncate, writeFile } from "node:fs/promises";
import path from "node:path";
import { logger } from "../logger.js";
import { refuseLinkOutOfProject } from "../project-files.js";
import type { RunSummary } from "../protocol.js";

export async function prepareReportPath(outPath: string): Promise<void> {
  refuseLinkOutOfProject(outPath);
  await mkdir(path.dirname(outPath), { recursive: true });
  const stats = await stat(outPath).catch(() => undefined);
  if (stats?.isDirectory()) throw new Error(`Can't write the JSON report to "${outPath}": it is a folder`);
  await removeEarlierReport(outPath);
}

// A run that dies must not leave the results of the last one behind.
export async function removeEarlierReport(outPath: string): Promise<void> {
  refuseLinkOutOfProject(outPath);
  const stats = await lstat(outPath).catch(() => undefined);
  if (!stats?.isFile()) return;
  // The file can be writable in a folder that isn't, or be a mount point.
  await rm(outPath).catch(() => truncate(outPath).catch(() => {}));
}

export async function writeRunSummaryJson(result: RunSummary, outPath: string): Promise<void> {
  refuseLinkOutOfProject(outPath);
  await writeFile(outPath, JSON.stringify(result, null, 2), "utf-8");
  logger.info(`JSON report saved to ${outPath}`);
}
