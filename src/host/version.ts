import { readFileSync } from "node:fs";
import path from "node:path";
import { getPackageRoot } from "./bundler.js";

export function fridaTestVersion(): string {
  const manifest: unknown = JSON.parse(readFileSync(path.join(getPackageRoot(), "package.json"), "utf8"));
  return (manifest as { version: string }).version;
}
