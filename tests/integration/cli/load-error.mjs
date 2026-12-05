#!/usr/bin/env node
// CLI integration check, against a real Frida target, that frida-test reports an exception thrown while the agent
// bundle loads (with the suite's file and line) instead of "unable to find method 'runTests'", and exits
// non-zero; in watch mode it must report the error and keep watching.
//
// Usage: node tests/integration/cli/load-error.mjs <frida-test device and target options>
//   -U -f com.android.settings   Android device or emulator (npm run test:integration:cli:android)
//   -D local -f /bin/cat         local device; cat waits on the stdin this script keeps open
//
// Needs the host CLI to be built (npm run build).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const cliPath = path.join(repoRoot, "bin", "frida-test.js");
const fixtureDir = path.join(repoRoot, "tests", "integration", "cli", "fixtures", "load-error");
const globalsPath = path.join(repoRoot, "src", "agent-runtime", "globals.d.ts").replace(/\\/g, "/");
const targetArgs = process.argv.slice(2);
const WAIT_TIMEOUT_MS = 180_000;

const LOAD_ERROR = "boom at load";
const HIDDEN_ERROR = "unable to find method 'runTests'";
const ALL_PASSED = "All tests passed";
const WATCHING = "for changes... (press Ctrl+C to stop)";

const passingSuite = `/// <reference types="${globalsPath}" />
describe("watch", () => {
  it("passes", () => {
    expect(1).toBe(1);
  });
});
export {};
`;
const throwingSuite = `/// <reference types="${globalsPath}" />
throw new Error("${LOAD_ERROR}");
describe("watch", () => {
  it("is never run", () => {});
});
export {};
`;

/** What the frida-test runs of the current check printed (stdout and stderr), shown if the check fails. */
let cliOutput = "";

/** Runs the frida-test CLI against the target and collects its stdout and stderr. */
function startCli(args) {
  const child = spawn(process.execPath, [cliPath, ...targetArgs, "-t", "60", ...args], {
    cwd: repoRoot,
    // stdin stays open so that a local `-f /bin/cat` target keeps running
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, FORCE_COLOR: "0" },
  });
  let output = "";
  let exit;
  const listeners = new Set();
  const notify = () => listeners.forEach((listener) => listener());
  const onData = (chunk) => {
    output += chunk;
    cliOutput += chunk;
    notify();
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  const exited = new Promise((resolve) =>
    child.on("close", (code, signal) => {
      exit = { code, signal };
      notify();
      resolve(exit);
    }),
  );

  return {
    get output() {
      return output;
    },
    exited,
    /** Resolves with the output from `from` on once it contains `text`; rejects if the CLI exits first. */
    waitForOutput(text, from = 0) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => done(new Error(`Timed out waiting for "${text}"`)), WAIT_TIMEOUT_MS);
        const check = () => {
          if (output.indexOf(text, from) !== -1) done();
          else if (exit !== undefined) done(new Error(`frida-test exited (${JSON.stringify(exit)}) before printing "${text}"`));
        };
        const done = (error) => {
          clearTimeout(timer);
          listeners.delete(check);
          if (error) reject(error);
          else resolve(output.slice(from));
        };
        listeners.add(check);
        check();
      });
    },
    /** Stops watch mode the way a user does (Ctrl+C) and resolves with the exit status. */
    interrupt() {
      child.kill("SIGINT");
      return exited;
    },
    kill() {
      if (exit === undefined) child.kill("SIGKILL");
    },
  };
}

function assertReportsLoadError(output) {
  assert.ok(output.includes(LOAD_ERROR), `expected the output to contain "${LOAD_ERROR}"`);
  assert.match(output, /loadError\.test\.ts:\d+/, "expected the stack to name the suite file and line that threw");
  assert.ok(!output.includes(HIDDEN_ERROR), `expected the output not to contain "${HIDDEN_ERROR}"`);
}

async function withWatchDir(initialSuite, body) {
  const cacheDir = path.join(repoRoot, ".frida-test-cache");
  await mkdir(cacheDir, { recursive: true });
  const dir = await mkdtemp(path.join(cacheDir, "cli-watch-"));
  const suitePath = path.join(dir, "loadError.test.ts");
  await writeFile(suitePath, initialSuite);
  try {
    await body(dir, (content) => writeFile(suitePath, content));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const cases = [
  [
    "a single run reports the load error and exits non-zero",
    async () => {
      const cli = startCli([fixtureDir]);
      try {
        const { code } = await cli.exited;
        assertReportsLoadError(cli.output);
        assert.notEqual(code, 0, "expected a non-zero exit code");
      } finally {
        cli.kill();
      }
    },
  ],
  [
    "watch mode reports a suite that starts throwing on reload and keeps watching",
    () =>
      withWatchDir(passingSuite, async (dir, writeSuite) => {
        const cli = startCli(["-w", dir]);
        try {
          await cli.waitForOutput(WATCHING);
          assert.ok(cli.output.includes(ALL_PASSED), "expected the first run to pass");

          let mark = cli.output.length;
          await writeSuite(throwingSuite);
          assertReportsLoadError(await cli.waitForOutput(LOAD_ERROR, mark));

          mark = cli.output.length;
          await writeSuite(passingSuite);
          await cli.waitForOutput(ALL_PASSED, mark);

          mark = cli.output.length;
          await writeSuite(throwingSuite);
          assertReportsLoadError(await cli.waitForOutput(LOAD_ERROR, mark));

          const { code } = await cli.interrupt();
          assert.notEqual(code, 0, "expected a non-zero exit code after the last run failed");
        } finally {
          cli.kill();
        }
      }),
  ],
  [
    "watch mode reports a suite that throws on the first load and runs it once fixed",
    () =>
      withWatchDir(throwingSuite, async (dir, writeSuite) => {
        const cli = startCli(["-w", dir]);
        try {
          await cli.waitForOutput(WATCHING);
          assertReportsLoadError(cli.output);

          const mark = cli.output.length;
          await writeSuite(passingSuite);
          await cli.waitForOutput(ALL_PASSED, mark);

          const { code } = await cli.interrupt();
          assert.equal(code, 0, "expected exit code 0 after the last run passed");
        } finally {
          cli.kill();
        }
      }),
  ],
];

if (targetArgs.length === 0) {
  console.error("Usage: node tests/integration/cli/load-error.mjs <frida-test device and target options>, e.g. -U -f com.android.settings");
  process.exit(2);
}

let failed = 0;
for (const [name, run] of cases) {
  cliOutput = "";
  try {
    await run();
    console.log(`✓ ${name}`);
  } catch (error) {
    failed++;
    console.log(`✗ ${name}\n  ${error instanceof Error ? error.message : String(error)}`);
    // The output of the frida-test runs of this check, which is only shown when it fails.
    console.log(cliOutput.replace(/\n$/, "").replace(/^/gm, "    | "));
  }
}

console.log(`\n${cases.length - failed} of ${cases.length} load-error CLI checks passed`);
process.exitCode = failed > 0 ? 1 : 0;
