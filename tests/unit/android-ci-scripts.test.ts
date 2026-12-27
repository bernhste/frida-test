import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const SCRIPTS = ".github/scripts/android";
const CHECKS = ["load-error", "aborted-run", "reporting"];

let dir: string;
let cli: string;

async function writeTool(name: string, body: string): Promise<void> {
  await writeFile(join(dir, "tools", name), `#!/usr/bin/env bash\necho "${name} $*" >> "$CALLS"\n${body}\n`, { mode: 0o755 });
}

// A repository with stand-ins for frida-test, its CLI checks and every tool that would reach a device or the network.
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "android-ci-"));
  for (const folder of ["tools", "home", "package/bin", "package/node_modules/frida", SCRIPTS, "tests/integration/cli", "node_modules/frida"]) {
    await mkdir(join(dir, folder), { recursive: true });
  }
  for (const script of ["run-tests.sh", "install-frida-server.sh"]) {
    await copyFile(join(SCRIPTS, script), join(dir, SCRIPTS, script));
  }
  const record = (name: string) =>
    `require("node:fs").appendFileSync(process.env.CALLS, ["${name}", ...process.argv.slice(2)].join(" ") + "\\n");
     process.exitCode = process.env.FAIL === "${name}" ? 1 : 0;`;
  cli = join(dir, "package/bin/frida-test.js");
  await writeFile(cli, record("installed-frida-test"));
  for (const check of CHECKS) {
    await writeFile(
      join(dir, `tests/integration/cli/${check}.mjs`),
      `import { createRequire } from "node:module"; const require = createRequire(import.meta.url); ${record(check)}`,
    );
  }
  await writeFile(join(dir, "node_modules/frida/package.json"), '{"version":"1.0.0-repository"}');
  await writeFile(join(dir, "package/node_modules/frida/package.json"), '{"version":"2.0.0-installed"}');
  await writeTool("npx", "");
  await writeTool("npm", '[ "$FAIL" != npm ]');
  await writeTool("adb", "");
  await writeTool("timeout", 'shift 2; exec "$@"');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function run(script: string, args: string[], env: Record<string, string | undefined> = {}) {
  const { status, stdout, stderr } = spawnSync("bash", [join(SCRIPTS, script), ...args], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${join(dir, "tools")}${delimiter}${process.env.PATH}`,
      HOME: join(dir, "home"),
      CALLS: join(dir, "calls.log"),
      GITHUB_STEP_SUMMARY: join(dir, "summary.md"),
      FRIDA_TEST_CLI: cli,
      ...env,
    },
  });
  const calls = (await readFile(join(dir, "calls.log"), "utf8").catch(() => "")).split("\n");
  return { status, output: stdout + stderr, calls };
}

describe("run-tests.sh", () => {
  it("runs the suites of each runtime with the installed frida-test", async () => {
    const { status, calls } = await run("run-tests.sh", ["qjs", "v8"]);
    for (const runtime of ["qjs", "v8"]) {
      expect(calls).toContain(
        `installed-frida-test -U -f com.android.settings --runtime ${runtime} -o test-results-${runtime}.json ./tests/integration/suites/`,
      );
      for (const check of CHECKS) expect(calls).toContain(`${check} -U -f com.android.settings --runtime ${runtime}`);
    }
    expect(status).toBe(0);
  });

  it.each([
    ["not set", undefined],
    ["not there", "/nowhere/frida-test.js"],
  ])("fails without running anything when the installed frida-test is %s", async (_what, FRIDA_TEST_CLI) => {
    const { status, output, calls } = await run("run-tests.sh", ["qjs"], { FRIDA_TEST_CLI });
    expect(output).toContain("FRIDA_TEST_CLI");
    expect(calls).toEqual([""]);
    expect(status).not.toBe(0);
  });

  it.each(["npm", "installed-frida-test", ...CHECKS])("fails when %s fails", async (FAIL) => {
    const { status } = await run("run-tests.sh", ["qjs", "v8"], { FAIL });
    expect(status).not.toBe(0);
  });
});

describe("install-frida-server.sh", () => {
  it("installs the frida-server of the frida that the installed frida-test uses", async () => {
    const cache = join(dir, "home/.cache/frida-test/frida-server");
    await mkdir(cache, { recursive: true });
    await writeFile(join(cache, "frida-server-2.0.0-installed-android-x86_64"), "");
    await writeTool("node", '[ "$1" = --input-type=module ] && { pwd >> "$CALLS"; exit 0; }\nexec "$REAL_NODE" "$@"');
    const { status, calls } = await run("install-frida-server.sh", [], { REAL_NODE: process.execPath });
    expect(calls).toContain(`adb push ${join(cache, "frida-server-2.0.0-installed-android-x86_64")} /data/local/tmp/frida-server`);
    expect(calls).toContain(join(dir, "package/bin"));
    expect(status).toBe(0);
  });
});

describe("the CLI checks", () => {
  it.each(CHECKS)("%s starts the frida-test of FRIDA_TEST_CLI", async (check) => {
    const { status } = spawnSync(process.execPath, [`tests/integration/cli/${check}.mjs`, "-U", "-f", "app"], {
      env: { ...process.env, CALLS: join(dir, "calls.log"), FRIDA_TEST_CLI: cli },
    });
    expect(await readFile(join(dir, "calls.log"), "utf8")).toMatch(/^installed-frida-test -U -f app /);
    expect(status).not.toBe(0);
  });
});
