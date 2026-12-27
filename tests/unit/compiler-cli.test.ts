import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const bundleAgent = jest.fn(async (_paths: string[], _options: object) => "BUNDLE");
let root: string;
const original = { cwd: process.cwd(), argv: process.argv, exitCode: process.exitCode };

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "compiler-cli-"));
  await mkdir(path.join(root, "project"));
  await writeFile(path.join(root, "victim"), "keep");
  process.chdir(path.join(root, "project"));
  await writeFile("package.json", "{}");
  await writeFile("a.test.ts", "");
  bundleAgent.mockClear();
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  process.chdir(original.cwd);
  process.argv = original.argv;
  process.exitCode = original.exitCode;
  jest.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

async function run(...args: string[]): Promise<void> {
  process.argv = ["node", "frida-test-compile", ...args];
  jest.resetModules();
  jest.doMock("../../src/host/bundler.js", () => ({ bundleAgent }));
  require("../../src/host/cli-frida-test-compiler.js");
  await new Promise((resolve) => setTimeout(resolve, 50));
}

it("passes on the folders that tests may import from, and writes the bundle", async () => {
  await run("a.test.ts", "-o", "agent.js", "--allow-imports-from", "../x", "--allow-imports-from", "../y");
  expect(bundleAgent.mock.calls[0][1]).toEqual({ keep: false, allowImportsFrom: ["../x", "../y"] });
  expect(await readFile("agent.js", "utf8")).toBe("BUNDLE");
});

it("doesn't write the bundle through a symbolic link that leads out of the project", async () => {
  await symlink("../victim", "agent.js");
  await run("a.test.ts", "-o", "agent.js");
  expect(process.exitCode).toBe(1);
  expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/agent\.js" leads out of the project/));
  expect(bundleAgent).not.toHaveBeenCalled();
  expect(await readFile("../victim", "utf8")).toBe("keep");
});
