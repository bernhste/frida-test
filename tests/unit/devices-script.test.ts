import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { transformFile } from "@swc/core";
import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const CHECKS = ["load-error", "aborted-run", "reporting"];
const TARGET = "-D emulator-5554 -f com.android.settings";
const SUITES = "./tests/integration/suites/";

let dir: string;
let adbServer: Server;

// A repository with one Android device, whose adb server, adb, frida-test and CLI checks are stand-ins.
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "devices-"));
  for (const folder of ["tools", "scripts", "bin", "dist/host", "tests/integration/cli"]) await mkdir(join(dir, folder), { recursive: true });
  await copyFile("scripts/devices.mjs", join(dir, "scripts/devices.mjs"));
  await writeFile(join(dir, "package.json"), '{"type":"module"}');
  const { code } = await transformFile("src/host/cli-options.ts", { swcrc: false, jsc: { target: "es2024", parser: { syntax: "typescript" } } });
  await writeFile(join(dir, "dist/host/cli-options.js"), code);
  const record = (name: string) =>
    `import { appendFileSync } from "node:fs"; appendFileSync(process.env.CALLS, ["${name}", ...process.argv.slice(2)].join(" ") + "\\n");`;
  await writeFile(join(dir, "bin/frida-test.js"), record("frida-test"));
  for (const check of CHECKS) await writeFile(join(dir, `tests/integration/cli/${check}.mjs`), record(check));
  await writeFile(join(dir, "tools/npx"), "#!/bin/sh\n", { mode: 0o755 });
  await writeFile(join(dir, "tools/adb"), "#!/bin/sh\necho device\n", { mode: 0o755 });

  adbServer = createServer((socket) => socket.on("error", () => {}));
  await new Promise<void>((resolve) => adbServer.listen(0, "127.0.0.1", resolve));
  const { port } = adbServer.address() as AddressInfo;
  await writeFile(join(dir, "frida-test-devices.yaml"), `droid: { adb: 127.0.0.1:${port}, serial: emulator-5554 }\n`);
});

afterEach(async () => {
  await new Promise((resolve) => adbServer.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

async function devices(...args: string[]) {
  const child = spawn(process.execPath, [join(dir, "scripts/devices.mjs"), ...args], {
    env: { ...process.env, PATH: `${join(dir, "tools")}${delimiter}${process.env.PATH}`, CALLS: join(dir, "calls.log") },
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const status = await new Promise((resolve) => child.on("close", resolve));
  const calls = (await readFile(join(dir, "calls.log"), "utf8").catch(() => "")).split("\n").filter(Boolean);
  return { status, output, calls };
}

describe("devices.mjs", () => {
  it("runs all suites on both runtimes", async () => {
    const { status, calls } = await devices("test", "-a");
    expect(calls).toEqual([`frida-test ${TARGET} --runtime qjs ${SUITES}`, `frida-test ${TARGET} --runtime v8 ${SUITES}`]);
    expect(status).toBe(0);
  });

  it.each([
    ["-g", "tests"],
    ["-g", "/regex/"],
    ["-o", "./report.json"],
  ])("runs all suites with %s %s, whose value is no path of a test", async (option, value) => {
    const { calls } = await devices("test", "-a", "--", "--runtime", "qjs", option, value);
    expect(calls).toEqual([`frida-test ${TARGET} --runtime qjs ${option} ${value} ${SUITES}`]);
  });

  it("runs only the given test files", async () => {
    const { calls } = await devices("test", "-a", "--", "--runtime=v8", "tests/a.test.ts");
    expect(calls).toEqual([`frida-test ${TARGET} --runtime=v8 tests/a.test.ts`]);
  });

  it("runs the CLI checks on the given runtime", async () => {
    const { calls } = await devices("test", "-a", "--cli", "--", "--runtime", "v8");
    expect(calls.slice(1)).toEqual(CHECKS.map((check) => `${check} ${TARGET} --runtime v8`));
  });

  it.each([
    ["no command", []],
    ["options without a command", ["-a"]],
    ["the help of frida-test", ["test", "-a", "--", "--help"]],
    ["the version of frida-test", ["test", "-a", "--", "--version"]],
    ["an option that frida-test doesn't have", ["test", "-a", "--", "--nope"]],
    ["devices next to --local-simulator", ["test", "--local-simulator", "-a"]],
  ])("exits with 2 and runs nothing for %s", async (_what, args) => {
    const { status, calls } = await devices(...args);
    expect(calls).toEqual([]);
    expect(status).toBe(2);
  });

  it("exits with 0 for its own help", async () => {
    expect((await devices("--help")).status).toBe(0);
  });
});
