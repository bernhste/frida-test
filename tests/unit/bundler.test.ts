import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

interface CompilerResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  error?: Error;
}
interface CompilerOptions {
  cwd: string;
  shell?: boolean;
}
const ok: CompilerResult = { status: 0, signal: null, stdout: "", stderr: "" };

// The lines of the bundle that name the files in it, as frida-compile writes them.
let embedded: (entrypointSource: string) => string[] = () => [];

const fridaCompile = jest.fn((_cmd: string, args: string[], _options: CompilerOptions): CompilerResult => {
  const { readFileSync, writeFileSync } = require("node:fs") as typeof import("node:fs");
  const entrypoint = args[args.length - 3]; // [..., entrypoint, "-o", outfile]
  const lines = [`// bundle of ${entrypoint}`, ...embedded(readFileSync(entrypoint, "utf8")), "// agentRuntime.ts"];
  writeFileSync(args[args.length - 1], `${lines.join("\n")}\n`, "utf8");
  return ok;
});

type OnExit = (failure: Error | null, stdout: string, stderr: string) => void;

jest.mock("node:child_process", () => ({
  execFile: (cmd: string, args: string[], options: CompilerOptions, onExit: OnExit) => {
    const { status, signal, stdout, stderr, error } = fridaCompile(cmd, args, options);
    const failure = status === 0 ? null : (error ?? Object.assign(new Error("Command failed"), { code: status, signal }));
    setImmediate(() => onExit(failure, stdout, stderr));
  },
}));

const { bundleAgent, describeCompileFailure } = require("../../src/host/bundler.js") as typeof import("../../src/host/bundler.js");

let root: string;
let originalCwd: string;

async function writeFixture(name: string, body: string): Promise<string> {
  const p = join(root, name);
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, body, "utf8");
  return p;
}

const workDirOf = (call = 0) => fridaCompile.mock.calls[call][2].cwd;
const entrypointImports = async () =>
  (await readFile(join(workDirOf(), "agentRuntime.ts"), "utf8"))
    .split("\n")
    .filter((line) => /^import .*(?:file\d|suite\d|setup\d)/.test(line))
    .map((line) => line.replace(`${root}/`, ""));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bundler-"));
  await mkdir(join(root, "node_modules"), { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "fixture-project" }), "utf8");
  originalCwd = process.cwd();
  process.chdir(root);
  fridaCompile.mockClear();
  embedded = () => [];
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
    expect(fridaCompile).toHaveBeenCalledTimes(2);
    expect(first).toMatch(/^\/\/ bundle of .*agentRuntime\.ts/);
    expect(second).not.toBe(first);
  });

  it("runs frida-test's own frida-compile with Node.js, without a shell", async () => {
    await mkdir(join(root, "node_modules", ".bin"), { recursive: true });
    await writeFixture("node_modules/.bin/frida-compile", "#!/bin/sh\nexit 99\n");
    await bundleAgent([await writeFixture("a.test.ts", "// v1")]);

    const [cmd, args, options] = fridaCompile.mock.calls[0];
    expect(cmd).toBe(process.execPath);
    expect(args[0]).toMatch(/[\\/]frida-compile[\\/]dist[\\/]cli\.js$/);
    expect(args[0].startsWith(root)).toBe(false);
    expect(options.shell).toBe(false);
  });

  it("imports the suites into the entrypoint by their absolute paths, with the extension that tells a.test.ts from a.test.tsx", async () => {
    const suite = await writeFixture("a.test.ts", "// v1");
    await bundleAgent([suite], { keep: true });
    const [, args] = fridaCompile.mock.calls[0];
    expect(await readFile(args[args.length - 3], "utf8")).toContain(
      `import * as suite0 from ${JSON.stringify(join(root, "a.test.ts").replace(/\\/g, "/"))};`,
    );
  });

  it("keeps the suites and the runtime of a project whose package.json says that its files have no side effects", async () => {
    await writeFixture("package.json", JSON.stringify({ name: "fixture-project", sideEffects: false }));
    const suites = [await writeFixture("a.test.ts", "// a"), await writeFixture("b.test.ts", "// b")];
    await bundleAgent(suites, { keep: true });

    const workDir = fridaCompile.mock.calls[0][2].cwd;
    expect(await readFile(join(workDir, "agentRuntime.ts"), "utf8")).toContain("export const suites: unknown[] = [suite0, suite1];");
    expect(JSON.parse(await readFile(join(workDir, "package.json"), "utf8"))).toEqual({ type: "module" });
  });

  it("tells the agent before each test file which one it is, by the path of the source maps and by the one for people", async () => {
    await bundleAgent([await writeFixture("sub/a.test.ts", ""), await writeFixture("b c.test.ts", "")], { keep: true });
    expect(await entrypointImports()).toEqual([
      'import "./file0.js";',
      'import * as suite0 from "sub/a.test.ts";',
      'import "./file1.js";',
      'import * as suite1 from "b c.test.ts";',
    ]);
    expect(await readFile(join(workDirOf(), "file0.ts"), "utf8")).toContain('beginFile("../../sub/a.test.ts", "sub/a.test.ts");');
    expect(await readFile(join(workDirOf(), "file1.ts"), "utf8")).toContain('beginFile("../../b c.test.ts", "b c.test.ts");');
  });

  describe("with files that are only imported to run them", () => {
    const suites = async () => {
      await writeFixture("tests/setup.ts", 'import "./deep.js";');
      await writeFixture("tests/deep.ts", "");
      await writeFixture("tests/patch.ts", "");
      await writeFixture("tests/helper.ts", 'import "./patch.js"; export const value = 1;');
      await writeFixture("tests/types.ts", 'import "./only-for-types.js"; export interface T {}');
      await writeFixture("tests/only-for-types.ts", "");
      await writeFixture("tests/off.ts", "");
      const a = 'import { value } from "./helper.js"; import { T } from "./types.js"; import "./setup.js"; // import "./off.js";';
      return [await writeFixture("tests/a.test.ts", a), await writeFixture("tests/b.test.ts", 'import "./setup.js";')];
    };

    it.each([[false], [[]], [["*.css"]]])("imports them before their suite when package.json has sideEffects: %j", async (sideEffects) => {
      await writeFixture("package.json", JSON.stringify({ sideEffects }));
      embedded = () => ["// ../../tests/helper.ts"];
      await bundleAgent(await suites(), { keep: true });
      expect(await entrypointImports()).toEqual([
        'import "./file0.js";',
        'import * as setup0_0 from "tests/patch.ts";',
        'import * as setup0_1 from "tests/helper.ts";',
        'import * as setup0_2 from "tests/deep.ts";',
        'import * as setup0_3 from "tests/setup.ts";',
        'import * as suite0 from "tests/a.test.ts";',
        'import "./file1.js";',
        'import * as suite1 from "tests/b.test.ts";',
      ]);
      expect(await readFile(join(workDirOf(), "agentRuntime.ts"), "utf8")).toContain("[setup0_0, setup0_1, setup0_2, setup0_3, suite0, suite1]");
    });

    it("finds those below a file that is only in the bundle since the last compile", async () => {
      await writeFixture("package.json", JSON.stringify({ sideEffects: false }));
      const suite = await writeFixture("a.test.ts", 'import "./setup.js";');
      await writeFixture("setup.ts", 'import { value } from "./helper.js"; use(value);');
      await writeFixture("helper.ts", 'import "./patch.js"; export const value = 1;');
      await writeFixture("patch.ts", "");
      embedded = (source) => (source.includes("setup.ts") ? ["// ../../helper.ts"] : []);
      await bundleAgent([suite], { keep: true });
      expect(await entrypointImports()).toEqual([
        'import "./file0.js";',
        'import * as setup0_0 from "patch.ts";',
        'import * as setup0_1 from "helper.ts";',
        'import * as setup0_2 from "setup.ts";',
        'import * as suite0 from "a.test.ts";',
      ]);
    });

    it("follows an import of names through a file that only passes them on", async () => {
      await writeFixture("package.json", JSON.stringify({ sideEffects: false }));
      const suite = await writeFixture("a.test.ts", 'import { value } from "./index.js"; use(value);');
      await writeFixture("index.ts", 'export * from "./more.js"; export { value } from "./value.js";');
      await writeFixture("more.ts", "");
      await writeFixture("value.ts", "export const value = 1;");
      embedded = () => ["// ../../value.ts"];
      await bundleAgent([suite], { keep: true });
      expect((await entrypointImports())[1]).toBe('import * as setup0_0 from "more.ts";');
    });

    it.each([[undefined], [true]])("leaves the order to the compiler when package.json has sideEffects: %j", async (sideEffects) => {
      await writeFixture("package.json", JSON.stringify({ sideEffects }));
      embedded = () => ["// ../../tests/helper.ts"];
      await bundleAgent(await suites(), { keep: true });
      expect(fridaCompile).toHaveBeenCalledTimes(1);
      expect((await entrypointImports()).join()).not.toContain("setup0");
    });
  });

  describe("with frida-java-bridge", () => {
    const install = async (dir: string) => {
      await writeFixture(`${dir}node_modules/frida-java-bridge/package.json`, '{"name":"frida-java-bridge","main":"index.js"}');
      return writeFixture(`${dir}node_modules/frida-java-bridge/index.js`, "");
    };
    const javaBridge = () => readFile(join(workDirOf(), "javaBridge.ts"), "utf8");

    it("gives the runtime the copy that belongs to the file that imports it", async () => {
      await install("");
      const copy = await install("packages/b/");
      await writeFixture("packages/b/src/java.ts", 'import Java from "frida-java-bridge"; export const activity = Java;');
      await bundleAgent([await writeFixture("a.test.ts", 'import { activity } from "./packages/b/src/java.js";')], { keep: true });
      expect(await javaBridge()).toBe(`// @ts-nocheck\nexport { default as Java } from ${JSON.stringify(copy)};\n`);
    });

    it.each(["", 'import type Java from "frida-java-bridge";', '// import Java from "frida-java-bridge";'])(
      "leaves it out without an import: %s",
      async (source) => {
        await install("");
        await bundleAgent([await writeFixture("a.test.ts", source)], { keep: true });
        expect(await javaBridge()).toContain("Java: JavaBridge | undefined = undefined;");
      },
    );
  });

  it("imports a suite of a folder whose name is a replacement pattern of String.replace", async () => {
    await mkdir(join(root, "a$&b$$c$'d"));
    const suite = await writeFixture("a$&b$$c$'d/a.test.ts", "// v1");
    await bundleAgent([suite], { keep: true });
    const [, args] = fridaCompile.mock.calls[0];
    expect(await readFile(args[args.length - 3], "utf8")).toContain(`from ${JSON.stringify(join(root, "a$&b$$c$'d", "a.test.ts"))};\n`);
  });

  it("turns off the type check of its own runtime files, not of the test files", async () => {
    const suite = await writeFixture("a.test.ts", "// v1");
    await bundleAgent([suite], { keep: true });

    const workDir = fridaCompile.mock.calls[0][2].cwd;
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

    const config = JSON.parse(await readFile(join(fridaCompile.mock.calls[0][2].cwd, "tsconfig.json"), "utf8")) as Record<string, unknown>;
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
      expect(fridaCompile).not.toHaveBeenCalled();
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

    describe("and whose tests import files from outside", () => {
      const suite = () => writeFixture("a.test.ts", "// v1");
      const fromWorkDir = (file: string) => `../../${relative(root, file)}`;
      let secret: string;
      beforeEach(async () => {
        secret = join(outside, "config.json");
        await writeFile(secret, "{}");
      });

      it.each([
        ["a script", (file: string) => `// ${file}`],
        ["a style sheet", (file: string) => `/* ${file} */`],
        ["an import with a query", (file: string) => `// ${file}?x#y`],
      ])("refuses to use the bundle and names the file: %s", async (_what, line) => {
        embedded = () => [line(fromWorkDir(secret))];
        const failure = bundleAgent([await suite()], { keep: true });
        await expect(failure).rejects.toThrow(`from outside the project, which would be copied to the target:\n  ${secret}\n`);
        await expect(failure).rejects.toThrow(/Move them into the project, or install them as a package/);
        await expect(lstat(join(workDirOf(), "agentRuntime.bundle.js"))).rejects.toMatchObject({ code: "ENOENT" });
      });

      it("refuses a link of the project to a file outside, also in node_modules and when node_modules is one", async () => {
        await rm(join(root, "node_modules"), { recursive: true });
        await symlink(outside, join(root, "node_modules"), "dir");
        await symlink(secret, join(root, "link.json"));
        for (const name of ["link.json", "node_modules/config.json"]) {
          embedded = () => [`// ../../${name}`];
          await expect(bundleAgent([await suite()])).rejects.toThrow(secret);
        }
      });

      it("refuses a file whose enum the compiler puts into the test without naming the file", async () => {
        await writeFile(join(outside, "keys.ts"), "export const enum Key { A = 'x' }");
        const source = `import { Key } from ${JSON.stringify(join(outside, "keys.js"))};`;
        await expect(bundleAgent([await writeFixture("a.test.ts", source)])).rejects.toThrow(join(outside, "keys.ts"));
      });

      it("accepts only the folder that frida-test is installed in, from a package below it", async () => {
        const inner = join(root, "app", "testing");
        await writeFixture("package.json", '{"workspaces":["app"]}');
        await writeFixture("app/node_modules/frida-test/package.json", "{}");
        await writeFixture("app/testing/package.json", "{}");
        const test = await writeFixture("app/testing/a.test.ts", "");
        const inside = await writeFixture("app/src/x.ts", "");
        const sibling = await writeFixture("shared/y.ts", "");
        process.chdir(inner);
        embedded = () => [`// ../../${relative(inner, inside)}`];
        await expect(bundleAgent([test])).resolves.toContain("src/x.ts");
        embedded = () => [`// ../../${relative(inner, sibling)}`];
        await expect(bundleAgent([test])).rejects.toThrow(sibling);
      });

      it("accepts the project, its workspace and the node_modules above it, and text that only looks like a path", async () => {
        const inner = join(root, "work", "packages", "a");
        const test = await writeFixture("work/packages/a/a.test.ts", "");
        await writeFixture("work/packages/a/package.json", "{}");
        await writeFixture("work/package.json", '{"workspaces":["packages/*"]}');
        const files = [await writeFixture("work/shared/x.ts", ""), await writeFixture("node_modules/pkg/index.js", "")];
        process.chdir(inner);
        embedded = () => [...files.map((file) => `// ../../${relative(inner, file)}`), "// ../../../nowhere.json", "// a comment"];
        await expect(bundleAgent([test])).resolves.toContain("shared/x.ts");
      });

      it("refuses a bundle that doesn't name its files", async () => {
        fridaCompile.mockImplementationOnce((_cmd, args) => {
          (require("node:fs") as typeof import("node:fs")).writeFileSync(args[args.length - 1], "minified()");
          return ok;
        });
        await expect(bundleAgent([await suite()])).rejects.toThrow(/Can't check which files are in the bundle/);
      });
    });

    it("refuses a link where the compiler would write the declarations of a pattern file", async () => {
      await writeFixture("lib/p.hexpat", "");
      await symlink(join(outside, "victim"), join(root, "lib", "p.hexpat.d.ts"));
      await expect(bundleAgent([await writeFixture("a.test.ts", "// v1")])).rejects.toThrow(/p\.hexpat\.d\.ts" is a symbolic link that leads out/);
      expect(fridaCompile).not.toHaveBeenCalled();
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
      fridaCompile.mockImplementationOnce((cmd, args, options) => ({ ...fridaCompile.getMockImplementation()!(cmd, args, options), stdout: "note" }));
      await bundleAgent([await writeFixture("a.test.ts", "// v1")]);
      expect(printed()).toBe("note\n");
    });

    it("escapes control characters of a test file in frida-compile's output, but keeps the compiler's colours", async () => {
      const stdout =
        "\u001b[36m\u001b[1ma.test.ts\u001b[22m\u001b[39m - \u001b[31m\u001b[1merror\u001b[22m\u001b[39m: '\u001b]0;title\u0007\u001b[2J\u001b[8m\u202e'\n";
      fridaCompile.mockImplementationOnce(() => ({ status: 1, signal: null, stdout, stderr: "" }));
      await expect(bundleAgent([await writeFixture("a.test.ts", "x")])).rejects.toThrow(/exited with code 1/);
      expect(printed()).toBe(
        "\u001b[36m\u001b[1ma.test.ts\u001b[22m\u001b[39m - \u001b[31m\u001b[1merror\u001b[22m\u001b[39m: '\\u001b]0;title\\u0007\\u001b[2J\\u001b[8m\\u202e'\n",
      );
    });

    it("shows the paths of its messages from the current directory", async () => {
      await mkdir(join(root, "tests"));
      process.chdir(join(root, "tests"));
      const stdout =
        "../../tests/a.test.ts:1:22 - error TS2322: no\n\u001b[36m\u001b[1m../../b c.ts\u001b[22m\u001b[39m:\u001b[33m1\u001b[39m:\u001b[33m2\u001b[39m - error TS1: at 1:2 - x\n";
      fridaCompile.mockImplementationOnce(() => ({ status: 1, signal: null, stdout, stderr: "" }));
      await expect(bundleAgent([await writeFixture("tests/a.test.ts", "x")])).rejects.toThrow();
      expect(printed()).toBe(stdout.replace("../../tests/", "").replace("../../b c.ts", "../b c.ts"));
    });

    it("explains a Frida binding built without its compiler backend", async () => {
      const stderrOfCompile = "Error: Compiler backend disabled at build-time\n    at main (cli.js:1:1)\n";
      fridaCompile.mockImplementationOnce(() => ({ status: 1, signal: null, stdout: "", stderr: stderrOfCompile }));
      const failure = bundleAgent([await writeFixture("a.test.ts", "// v1")]);
      await expect(failure).rejects.toThrow(/built without its compiler backend.*Go >= 1\.26/s);
      expect(printed()).toBe(stderrOfCompile);
    });

    it("says how it failed when the output has no known cause", async () => {
      fridaCompile.mockImplementationOnce(() => ({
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
      fridaCompile.mockImplementationOnce(() => ({ status: null, signal: null, stdout: "", stderr: "", error }));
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
