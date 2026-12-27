import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface SpawnResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  error?: Error;
}
const ok: SpawnResult = { status: 0, signal: null, stdout: "", stderr: "" };

const spawnSync = jest.fn((_cmd: string, args: string[], _options: { cwd: string; shell?: boolean }): SpawnResult => {
  const { writeFileSync } = require("node:fs") as typeof import("node:fs");
  const entrypoint = args[args.length - 3]; // [..., entrypoint, "-o", outfile]
  writeFileSync(args[args.length - 1], `// bundle of ${entrypoint}\n`, "utf8");
  return ok;
});

jest.mock("node:child_process", () => ({ spawnSync }));

const { bundleAgent, describeCompileFailure } = require("../../src/host/bundler.js") as typeof import("../../src/host/bundler.js");

let root: string;
let originalCwd: string;

async function writeFixture(name: string, body: string): Promise<string> {
  const p = join(root, name);
  await writeFile(p, body, "utf8");
  return p;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bundler-"));
  await mkdir(join(root, "node_modules"), { recursive: true });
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

  it("compiles on every call: nothing is cached", async () => {
    const suite = await writeFixture("a.test.ts", "// v1");

    const first = await bundleAgent([suite]);
    const second = await bundleAgent([suite]);
    expect(spawnSync).toHaveBeenCalledTimes(2);
    expect(first).toMatch(/^\/\/ bundle of .*agentRuntime\.ts/);
    expect(second).not.toBe(first);
  });

  it("runs frida-test's own frida-compile with Node.js, without a shell", async () => {
    await mkdir(join(root, "node_modules", ".bin"), { recursive: true });
    await writeFixture("node_modules/.bin/frida-compile", "#!/bin/sh\nexit 99\n");
    await bundleAgent([await writeFixture("a.test.ts", "// v1")]);

    const [cmd, args, options] = spawnSync.mock.calls[0];
    expect(cmd).toBe(process.execPath);
    expect(args[0]).toMatch(/[\\/]frida-compile[\\/]dist[\\/]cli\.js$/);
    expect(args[0].startsWith(root)).toBe(false);
    expect(options.shell).toBe(false);
  });

  it("imports the suites into the entrypoint by their absolute paths, with the extension that tells a.test.ts from a.test.tsx", async () => {
    const suite = await writeFixture("a.test.ts", "// v1");
    await bundleAgent([suite], { keep: true });
    const [, args] = spawnSync.mock.calls[0];
    expect(await readFile(args[args.length - 3], "utf8")).toContain(
      `import * as suite0 from ${JSON.stringify(join(root, "a.test.ts").replace(/\\/g, "/"))};`,
    );
  });

  it("keeps the suites and the runtime of a project whose package.json says that its files have no side effects", async () => {
    await writeFixture("package.json", JSON.stringify({ name: "fixture-project", sideEffects: false }));
    const suites = [await writeFixture("a.test.ts", "// a"), await writeFixture("b.test.ts", "// b")];
    await bundleAgent(suites, { keep: true });

    const workDir = spawnSync.mock.calls[0][2].cwd;
    expect(await readFile(join(workDir, "agentRuntime.ts"), "utf8")).toContain("export const suites: unknown[] = [suite0, suite1];");
    expect(JSON.parse(await readFile(join(workDir, "package.json"), "utf8"))).toEqual({ type: "module" });
  });

  it("imports a suite of a folder whose name is a replacement pattern of String.replace", async () => {
    await mkdir(join(root, "a$&b$$c$'d"));
    const suite = await writeFixture("a$&b$$c$'d/a.test.ts", "// v1");
    await bundleAgent([suite], { keep: true });
    const [, args] = spawnSync.mock.calls[0];
    expect(await readFile(args[args.length - 3], "utf8")).toContain(`from ${JSON.stringify(join(root, "a$&b$$c$'d", "a.test.ts"))};\n`);
  });

  it("turns off the type check of its own runtime files, not of the test files", async () => {
    const suite = await writeFixture("a.test.ts", "// v1");
    await bundleAgent([suite], { keep: true });

    const workDir = spawnSync.mock.calls[0][2].cwd;
    const runtimeFiles = (await readdir(workDir)).filter((name) => name.endsWith(".ts"));
    expect(runtimeFiles).toEqual(expect.arrayContaining(["agentRuntime.ts", "globals.d.ts", "matchers.ts", "registry.ts"]));
    for (const name of runtimeFiles) {
      expect(await readFile(join(workDir, name), "utf8")).toMatch(/^\/\/ @ts-nocheck\n/);
    }
    expect(await readFile(suite, "utf8")).toBe("// v1");
  });

  it("compiles with the project's tsconfig.json, except for the options of its build output", async () => {
    await writeFixture("tsconfig.json", "{}");
    await bundleAgent([await writeFixture("a.test.ts", "// v1")], { keep: true });

    const config = JSON.parse(await readFile(join(spawnSync.mock.calls[0][2].cwd, "tsconfig.json"), "utf8")) as Record<string, unknown>;
    expect(config).toEqual({
      extends: join(root, "tsconfig.json"),
      compilerOptions: {
        rootDir: root,
        composite: null,
        tsBuildInfoFile: null,
        sourceMap: null,
        inlineSources: null,
        sourceRoot: null,
        mapRoot: null,
        declarationMap: null,
        emitDeclarationOnly: null,
        isolatedDeclarations: null,
      },
      include: [],
      exclude: [],
    });
  });

  it("removes the temporary workdir unless keep is set", async () => {
    const suite = await writeFixture("a.test.ts", "// v1");
    await bundleAgent([suite]);

    expect(await readFile(join(root, ".frida-test-cache", ".gitignore"), "utf8")).toBe("*\n");
    expect(await readdir(join(root, ".frida-test-cache"))).toEqual([".gitignore"]);

    await bundleAgent([suite], { keep: true });
    expect(await readdir(join(root, ".frida-test-cache"))).toHaveLength(2);
  });

  it("removes the bundle cache of older versions", async () => {
    await mkdir(join(root, ".frida-test-cache", "bundles"), { recursive: true });
    await writeFixture(".frida-test-cache/bundles/0123.js", "// planted");
    await bundleAgent([await writeFixture("a.test.ts", "// v1")]);
    expect(await readdir(join(root, ".frida-test-cache"))).toEqual([".gitignore"]);
  });

  describe("in a project that is not trusted", () => {
    let outside: string;
    beforeEach(async () => {
      outside = await mkdtemp(join(tmpdir(), "bundler-outside-"));
    });
    afterEach(async () => {
      await rm(outside, { recursive: true, force: true });
    });

    it("refuses a .frida-test-cache that is a symbolic link", async () => {
      await symlink(outside, join(root, ".frida-test-cache"), "dir");
      await expect(bundleAgent([await writeFixture("a.test.ts", "// v1")])).rejects.toThrow(/is a symbolic link or not a directory/);
      expect(await readdir(outside)).toEqual([]);
      expect(spawnSync).not.toHaveBeenCalled();
    });

    it("does not write its .gitignore through a symbolic link", async () => {
      await mkdir(join(root, ".frida-test-cache"));
      const victim = join(outside, "victim");
      await symlink(victim, join(root, ".frida-test-cache", ".gitignore"));
      await bundleAgent([await writeFixture("a.test.ts", "// v1")]);
      await expect(lstat(victim)).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("removes a bundles symbolic link, not what it points to", async () => {
      await mkdir(join(root, ".frida-test-cache"));
      await writeFile(join(outside, "keep.txt"), "x");
      await symlink(outside, join(root, ".frida-test-cache", "bundles"), "dir");
      await bundleAgent([await writeFixture("a.test.ts", "// v1")]);
      expect(await readdir(outside)).toEqual(["keep.txt"]);
    });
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

    it("escapes control characters of a test file in frida-compile's output, but keeps the compiler's colours", async () => {
      const stdout =
        "\u001b[36m\u001b[1ma.test.ts\u001b[22m\u001b[39m - \u001b[31m\u001b[1merror\u001b[22m\u001b[39m: '\u001b]0;title\u0007\u001b[2J\u001b[8m\u202e'\n";
      spawnSync.mockImplementationOnce(() => ({ status: 1, signal: null, stdout, stderr: "" }));
      await expect(bundleAgent([await writeFixture("a.test.ts", "x")])).rejects.toThrow(/exited with code 1/);
      expect(printed()).toBe(
        "\u001b[36m\u001b[1ma.test.ts\u001b[22m\u001b[39m - \u001b[31m\u001b[1merror\u001b[22m\u001b[39m: '\\u001b]0;title\\u0007\\u001b[2J\\u001b[8m\\u202e'\n",
      );
    });

    it("explains a Frida binding built without its compiler backend", async () => {
      const stderrOfCompile = "Error: Compiler backend disabled at build-time\n    at main (cli.js:1:1)\n";
      spawnSync.mockImplementationOnce(() => ({ status: 1, signal: null, stdout: "", stderr: stderrOfCompile }));
      const failure = bundleAgent([await writeFixture("a.test.ts", "// v1")]);
      await expect(failure).rejects.toThrow(/built without its compiler backend.*Go >= 1\.26/s);
      expect(printed()).toBe(stderrOfCompile);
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
