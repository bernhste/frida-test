import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The files an entrypoint pulls in, following `import "<path>"` statements (`.js` resolved to the `.ts` next to it, if there is one). */
function collectSources(file: string, seen: Set<string> = new Set()): Set<string> {
  const { existsSync, readFileSync } = require("node:fs") as typeof import("node:fs");
  const { dirname, resolve } = require("node:path") as typeof import("node:path");
  if (seen.has(file) || !existsSync(file)) return seen;
  seen.add(file);
  for (const [, specifier] of readFileSync(file, "utf8").matchAll(/import\s+(?:.*from\s+)?"([^"]+)"/g)) {
    const target = resolve(dirname(file), specifier);
    const asTs = `${target.replace(/\.js$/, "")}.ts`;
    collectSources(existsSync(asTs) ? asTs : target, seen);
  }
  return seen;
}

/** Writes a Frida bundle like frida-compile's: a 📦 header, the code and a source map listing the sources. */
interface SpawnResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  error?: Error;
}
const ok: SpawnResult = { status: 0, signal: null, stdout: "", stderr: "" };

const spawnSync = jest.fn((_cmd: string, args: string[], options: { cwd: string }): SpawnResult => {
  const { writeFileSync } = require("node:fs") as typeof import("node:fs");
  const { relative } = require("node:path") as typeof import("node:path");
  const entrypoint = args[args.length - 3]; // [..., entrypoint, "-o", outfile]
  const outPath = args[args.length - 1];
  const sources = [...collectSources(entrypoint)].map((file) => relative(options.cwd, file));
  const code = "// stub bundle\nrpc.exports = { runTests: async () => ({}) };";
  const map = JSON.stringify({ version: 3, sources, mappings: "", names: [] });
  const header = `📦\n${Buffer.byteLength(code)} /agentRuntime.js\n${Buffer.byteLength(map)} /agentRuntime.js.map\n✄\n`;
  writeFileSync(outPath, `${header}${code}\n✄\n${map}`, "utf8");
  return ok;
});

jest.mock("node:child_process", () => ({ spawnSync }));

const { bundleAgent, describeCompileFailure, listBundleSources, parseFridaBundle } =
  require("../../src/host/bundler.js") as typeof import("../../src/host/bundler.js");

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
  spawnSync.mockClear();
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
    expect(spawnSync).toHaveBeenCalledTimes(1);

    const second = await bundleAgent([suite]);
    expect(spawnSync).toHaveBeenCalledTimes(1); // still 1 - cache hit, no recompile
    expect(second).toBe(first);
  });

  it("recompiles when a tsconfig that tsconfig.json extends changes, directly or through another one", async () => {
    await writeFixture("tsconfig.json", '{\n  // comment\n  "extends": "./configs/base",\n}');
    await mkdir(join(root, "configs"));
    await writeFixture("configs/base.json", '{ "extends": ["./strict.json"] }');
    await writeFixture("configs/strict.json", '{ "compilerOptions": { "strict": true } }');
    const suite = await writeFixture("a.test.ts", "// v1");

    await bundleAgent([suite]);
    await bundleAgent([suite]);
    expect(spawnSync).toHaveBeenCalledTimes(1);

    await writeFixture("configs/strict.json", '{ "compilerOptions": { "strict": false } }');
    await bundleAgent([suite]);
    expect(spawnSync).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a .d.ts file", "types/globals.d.ts"],
    ["a module the tests only import types from", "types/shapes.ts"],
    ["the lockfile", "package-lock.json"],
  ])("recompiles when %s changes, though the bundle doesn't hold it", async (_what, file) => {
    await mkdir(join(root, "types"));
    await writeFixture(file, "// v1");
    const suite = await writeFixture("a.test.ts", "// v1");

    await bundleAgent([suite]);
    await bundleAgent([suite]);
    expect(spawnSync).toHaveBeenCalledTimes(1);

    await writeFixture(file, "// v2");
    await bundleAgent([suite]);
    expect(spawnSync).toHaveBeenCalledTimes(2);
  });

  it("ignores TypeScript files under node_modules and dot-directories", async () => {
    await mkdir(join(root, "node_modules", "dep"), { recursive: true });
    await mkdir(join(root, ".git"));
    const suite = await writeFixture("a.test.ts", "// v1");

    await bundleAgent([suite]);
    await writeFixture("node_modules/dep/index.d.ts", "// new");
    await writeFixture(".git/hook.ts", "// new");
    await bundleAgent([suite]);
    expect(spawnSync).toHaveBeenCalledTimes(1);
  });

  it("recompiles when a test suite file's content changes", async () => {
    const suite = await writeFixture("a.test.ts", "// v1");
    await bundleAgent([suite]);
    expect(spawnSync).toHaveBeenCalledTimes(1);

    await writeFixture("a.test.ts", "// v2");
    await bundleAgent([suite]);
    expect(spawnSync).toHaveBeenCalledTimes(2);
  });

  it("bypasses the cache when keep is set, so there is a fresh workdir to keep", async () => {
    const suite = await writeFixture("a.test.ts", "// v1");
    await bundleAgent([suite]);
    expect(spawnSync).toHaveBeenCalledTimes(1);

    await bundleAgent([suite], { keep: true });
    expect(spawnSync).toHaveBeenCalledTimes(2);
  });

  it("still writes a fresh cache entry after a keep-forced recompile", async () => {
    const suite = await writeFixture("a.test.ts", "// v1");
    await bundleAgent([suite], { keep: true });
    expect(spawnSync).toHaveBeenCalledTimes(1);

    // a plain call right after should now hit the cache entry that the forced recompile just wrote
    await bundleAgent([suite]);
    expect(spawnSync).toHaveBeenCalledTimes(1);
  });

  it("recompiles when a module that a suite imports changes, and hits the cache when nothing changed", async () => {
    await writeFixture("helper.ts", "export const value = 1;");
    const suite = await writeFixture("a.test.ts", 'import { value } from "./helper.js";\nexport {};');

    await bundleAgent([suite]);
    await bundleAgent([suite]);
    expect(spawnSync).toHaveBeenCalledTimes(1); // unchanged: cache hit

    await writeFixture("helper.ts", "export const value = 2;");
    await bundleAgent([suite]);
    expect(spawnSync).toHaveBeenCalledTimes(2); // the helper changed: recompiled

    await bundleAgent([suite]);
    expect(spawnSync).toHaveBeenCalledTimes(2); // unchanged since: cache hit again
  });

  it("recompiles when a module that a suite imports is deleted", async () => {
    await writeFixture("helper.ts", "export const value = 1;");
    const suite = await writeFixture("a.test.ts", 'import "./helper.js";');
    await bundleAgent([suite]);

    await rm(join(root, "helper.ts"));
    await bundleAgent([suite]);
    expect(spawnSync).toHaveBeenCalledTimes(2);
  });

  it("tracks imported files under node_modules", async () => {
    await mkdir(join(root, "node_modules", "dep"), { recursive: true });
    await writeFixture("node_modules/dep/index.js", "export const v = 1;");
    const suite = await writeFixture("a.test.ts", 'import "./node_modules/dep/index.js";');
    await bundleAgent([suite]);

    await writeFixture("node_modules/dep/index.js", "export const v = 2;");
    await bundleAgent([suite]);
    expect(spawnSync).toHaveBeenCalledTimes(2);
  });

  it("stores a manifest without the files of the temporary workdir", async () => {
    await writeFixture("helper.ts", "export {};");
    const suite = await writeFixture("a.test.ts", 'import "./helper.js";');
    await bundleAgent([suite]);

    const { readdir } = require("node:fs/promises") as typeof import("node:fs/promises");
    const [manifestName] = (await readdir(join(root, ".frida-test-cache", "bundles"))).filter((f) => f.endsWith(".json"));
    const manifest = JSON.parse(await readFile(join(root, ".frida-test-cache", "bundles", manifestName), "utf8")) as {
      files: Array<{ path: string; sha256: string }>;
    };
    const { realpathSync } = require("node:fs") as typeof import("node:fs");
    expect(manifest.files.map((f) => realpathSync(f.path)).sort()).toEqual([
      realpathSync(join(root, "a.test.ts")),
      realpathSync(join(root, "helper.ts")),
    ]);
    expect(manifest.files[0].sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("does not cache a bundle whose sources can't be listed", async () => {
    spawnSync.mockImplementationOnce((_cmd: string, args: string[]) => {
      require("node:fs").writeFileSync(args[args.length - 1], "// no header, no source map\n", "utf8");
      return ok;
    });
    const warn = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      const suite = await writeFixture("a.test.ts", "// v1");
      await bundleAgent([suite]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("Could not list the source files of the agent bundle"));
      await bundleAgent([suite]);
      expect(spawnSync).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });

  it("gives different suites different cache entries", async () => {
    const a = await writeFixture("a.test.ts", "// a");
    const b = await writeFixture("b.test.ts", "// b");

    await bundleAgent([a]);
    await bundleAgent([b]);
    expect(spawnSync).toHaveBeenCalledTimes(2);
  });

  it("cleans up the temporary workdir unless keep is set", async () => {
    const suite = await writeFixture("a.test.ts", "// v1");
    await bundleAgent([suite]);

    const entries = await readFile(join(root, ".frida-test-cache", ".gitignore"), "utf8");
    expect(entries).toBe("*\n");

    const { readdir } = require("node:fs/promises") as typeof import("node:fs/promises");
    const cacheEntries = await readdir(join(root, ".frida-test-cache"));
    // only the .gitignore and the persistent "bundles" cache dir should remain - the per-run
    // temp workdir (a random mkdtemp name) must have been cleaned up.
    expect(cacheEntries.sort()).toEqual([".gitignore", "bundles"]);
  });

  describe("when frida-compile fails", () => {
    let stderr: jest.SpiedFunction<typeof process.stderr.write>;
    const printed = () => stderr.mock.calls.map((c) => String(c[0])).join("");
    beforeEach(() => {
      stderr = jest.spyOn(process.stderr, "write").mockImplementation(() => true);
    });
    afterEach(() => stderr.mockRestore());

    it("prints frida-compile's output to stderr, also when it succeeds", async () => {
      spawnSync.mockImplementationOnce((cmd, args, options) => ({ ...spawnSync.getMockImplementation()!(cmd, args, options), stdout: "note" }));
      await bundleAgent([await writeFixture("a.test.ts", "// v1")]);
      expect(printed()).toBe("note\n");
    });

    it("explains a Frida binding built without its compiler backend", async () => {
      const stderrOfCompile = "Error: Compiler backend disabled at build-time\n    at main (cli.js:1:1)\n";
      spawnSync.mockImplementationOnce(() => ({ status: 1, signal: null, stdout: "", stderr: stderrOfCompile }));
      const failure = bundleAgent([await writeFixture("a.test.ts", "// v1")]);
      await expect(failure).rejects.toThrow(/built without its compiler backend.*Go >= 1\.26/s);
      expect(printed()).toBe(stderrOfCompile);
      // nothing is cached for the failed compile
      spawnSync.mockClear();
      await bundleAgent([join(root, "a.test.ts")]);
      expect(spawnSync).toHaveBeenCalledTimes(1);
    });

    it("says how it failed when the output has no known cause", async () => {
      spawnSync.mockImplementationOnce(() => ({
        status: 2,
        signal: null,
        stdout: "a.test.ts(1,1): error TS2304: Cannot find name 'x'.\n",
        stderr: "",
      }));
      await expect(bundleAgent([await writeFixture("a.test.ts", "x")])).rejects.toThrow(
        /frida-compile failed .* it exited with code 2 \(see its output above\)$/,
      );
      expect(printed()).toContain("error TS2304");
    });

    it("passes on why it could not be started", async () => {
      const error = Object.assign(new Error("spawn npx ENOENT"), { code: "ENOENT" });
      spawnSync.mockImplementationOnce(() => ({ status: null, signal: null, stdout: "", stderr: "", error }));
      const failure = bundleAgent([await writeFixture("a.test.ts", "// v1")]);
      await expect(failure).rejects.toThrow(/could not be started: spawn npx ENOENT \(it printed nothing\)$/);
      await expect(failure).rejects.toMatchObject({ cause: error });
      expect(stderr).not.toHaveBeenCalled();
    });
  });
});

describe("describeCompileFailure", () => {
  const base = { entrypointPath: "/w/agentRuntime.ts", testSuitePaths: ["a.test.ts"], output: "", status: 1, signal: null };

  it("names the signal that killed frida-compile", () => {
    expect(describeCompileFailure({ ...base, status: null, signal: "SIGKILL", output: "x" })).toBe(
      'frida-compile failed for entrypoint "/w/agentRuntime.ts" with suites [a.test.ts]: it was killed by SIGKILL (see its output above)',
    );
  });

  it("recognises the missing compiler backend anywhere in the output", () => {
    expect(describeCompileFailure({ ...base, output: "frida-compile\nError: Compiler backend disabled at build-time" })).toMatch(
      /^frida-compile can't compile the test agent: the installed Frida binding .* without its compiler backend/,
    );
  });
});

describe("parseFridaBundle", () => {
  it("splits a bundle into its modules by the sizes in its header", () => {
    const a = "const s = '✄ ünïcode';";
    const b = "{}";
    const bundle = `📦\n${Buffer.byteLength(a)} /a.js\n${Buffer.byteLength(b)} /a.js.map\n✄\n${a}\n✄\n${b}`;
    expect([...parseFridaBundle(bundle)!]).toEqual([
      ["/a.js", a],
      ["/a.js.map", b],
    ]);
  });

  it("rejects text that is not a Frida bundle", () => {
    expect(parseFridaBundle("console.log(1);")).toBeUndefined();
    expect(parseFridaBundle("📦\n999 /a.js\n✄\nshort")).toBeUndefined();
  });
});

describe("listBundleSources", () => {
  const bundleWith = (sources: string[]): string => {
    const map = JSON.stringify({ version: 3, sources });
    return `📦\n1 /agentRuntime.js\n${Buffer.byteLength(map)} /agentRuntime.js.map\n✄\nx\n✄\n${map}`;
  };

  it("resolves the sources against the base that the entrypoint's entry implies", () => {
    // as frida-compile writes them when the tsconfig puts the base three levels below the project root
    const bundle = bundleWith(["../../../.frida-test-cache/w/mock.ts", "../../../tests/helper.ts", "../../../.frida-test-cache/w/agentRuntime.ts"]);
    expect(listBundleSources(bundle, "/p/.frida-test-cache/w/agentRuntime.ts")).toEqual([
      "/p/.frida-test-cache/w/mock.ts",
      "/p/tests/helper.ts",
      "/p/.frida-test-cache/w/agentRuntime.ts",
    ]);
  });

  it("handles sources relative to the work dir itself", () => {
    const bundle = bundleWith(["../../node_modules/dep/index.js", "agentRuntime.ts"]);
    expect(listBundleSources(bundle, "/p/cache/w/agentRuntime.ts")).toEqual(["/p/node_modules/dep/index.js", "/p/cache/w/agentRuntime.ts"]);
  });

  it("gives up when the entrypoint is not among the sources", () => {
    expect(listBundleSources(bundleWith(["../x.ts"]), "/p/w/agentRuntime.ts")).toBeUndefined();
    expect(listBundleSources("no bundle", "/p/w/agentRuntime.ts")).toBeUndefined();
  });
});
