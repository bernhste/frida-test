import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const execFileSync = jest.fn((_cmd: string, args: string[]) => {
  const outPath = args[args.length - 1];
  require("node:fs").writeFileSync(outPath, "// stub bundle\nrpc.exports = { runTests: async () => ({}) };\n", "utf8");
  return Buffer.from("");
});

jest.mock("node:child_process", () => ({ execFileSync }));

const { bundleAgent } = require("../../src/host/bundler.js") as typeof import("../../src/host/bundler.js");

let root: string;
let originalCwd: string;

async function writeFixture(name: string, body: string): Promise<string> {
  const p = join(root, name);
  await writeFile(p, body, "utf8");
  return p;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bundler-"));
  await mkdir(join(root, "node_modules"), { recursive: true }); // not strictly required, keeps fs probes cheap
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "fixture-project" }), "utf8");
  originalCwd = process.cwd();
  process.chdir(root);
  execFileSync.mockClear();
});

afterEach(async () => {
  process.chdir(originalCwd);
  await rm(root, { recursive: true, force: true });
});

describe("bundleAgent", () => {
  it("rejects an empty list of test suite paths", async () => {
    await expect(bundleAgent([])).rejects.toThrow(/at least one test suite path/);
  });

  it("compiles once and reuses the cached bundle for unchanged inputs", async () => {
    const suite = await writeFixture("a.test.ts", "// v1");

    const first = await bundleAgent([suite]);
    expect(execFileSync).toHaveBeenCalledTimes(1);

    const second = await bundleAgent([suite]);
    expect(execFileSync).toHaveBeenCalledTimes(1); // still 1 - cache hit, no recompile
    expect(second).toBe(first);
  });

  it("recompiles when a test suite file's content changes", async () => {
    const suite = await writeFixture("a.test.ts", "// v1");
    await bundleAgent([suite]);
    expect(execFileSync).toHaveBeenCalledTimes(1);

    await writeFixture("a.test.ts", "// v2");
    await bundleAgent([suite]);
    expect(execFileSync).toHaveBeenCalledTimes(2);
  });

  it("bypasses the cache when noCache is set, even for identical inputs", async () => {
    const suite = await writeFixture("a.test.ts", "// v1");
    await bundleAgent([suite]);
    expect(execFileSync).toHaveBeenCalledTimes(1);

    await bundleAgent([suite], { noCache: true });
    expect(execFileSync).toHaveBeenCalledTimes(2);
  });

  it("bypasses the cache when keep is set, so there is a fresh workdir to keep", async () => {
    const suite = await writeFixture("a.test.ts", "// v1");
    await bundleAgent([suite]);
    expect(execFileSync).toHaveBeenCalledTimes(1);

    await bundleAgent([suite], { keep: true });
    expect(execFileSync).toHaveBeenCalledTimes(2);
  });

  it("still writes a fresh cache entry after a keep/noCache-forced recompile", async () => {
    const suite = await writeFixture("a.test.ts", "// v1");
    await bundleAgent([suite], { noCache: true });
    expect(execFileSync).toHaveBeenCalledTimes(1);

    // a plain call right after should now hit the cache entry that the forced recompile just wrote
    await bundleAgent([suite]);
    expect(execFileSync).toHaveBeenCalledTimes(1);
  });

  it("gives different suites different cache entries", async () => {
    const a = await writeFixture("a.test.ts", "// a");
    const b = await writeFixture("b.test.ts", "// b");

    await bundleAgent([a]);
    await bundleAgent([b]);
    expect(execFileSync).toHaveBeenCalledTimes(2);
  });

  it("cleans up the temporary workdir unless keep is set", async () => {
    const suite = await writeFixture("a.test.ts", "// v1");
    await bundleAgent([suite], { noCache: true });

    const entries = await readFile(join(root, ".frida-test-cache", ".gitignore"), "utf8");
    expect(entries).toBe("*\n");

    const { readdir } = require("node:fs/promises") as typeof import("node:fs/promises");
    const cacheEntries = await readdir(join(root, ".frida-test-cache"));
    // only the .gitignore and the persistent "bundles" cache dir should remain - the per-run
    // temp workdir (a random mkdtemp name) must have been cleaned up.
    expect(cacheEntries.sort()).toEqual([".gitignore", "bundles"]);
  });
});
