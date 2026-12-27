#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const cliPath = process.env.FRIDA_TEST_CLI ?? path.join(repoRoot, "bin", "frida-test.js");
const fixtures = path.join(repoRoot, "tests", "integration", "cli", "fixtures");
const abortedRunDir = path.join(fixtures, "aborted-run");
const interruptedDir = path.join(fixtures, "interrupted");
const targetArgs = process.argv.slice(2);
// The fixtures' steps answer within milliseconds, so the checks don't wait frida-test's 5 s before they call an agent blocked.
const WATCHDOG_GRACE_MS = 1000;
// Well past the watchdog (300ms test timeout + grace) plus cleanup, well short of the 600s default -t.
const RUN_TIMEOUT_MS = 120_000;

let cliOutput = "";

async function runCli(args, { target = targetArgs, onStart = () => {}, onOutput = () => {} } = {}) {
  const outDir = await mkdtemp(path.join(tmpdir(), "frida-test-cli-"));
  const outPath = path.join(outDir, "report.json");
  try {
    const child = spawn(process.execPath, [cliPath, ...target, "-o", outPath, ...args], {
      cwd: repoRoot,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, FORCE_COLOR: "0", FRIDA_TEST_WATCHDOG_GRACE_MS: String(WATCHDOG_GRACE_MS) },
    });
    onStart(child);
    let output = "";
    const onData = (chunk) => {
      output += chunk;
      cliOutput += chunk;
      onOutput(output, child);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    const timer = setTimeout(() => child.kill("SIGKILL"), RUN_TIMEOUT_MS);
    const code = await new Promise((resolve) => child.on("close", resolve));
    clearTimeout(timer);
    assert.notEqual(code, null, `frida-test did not exit within ${RUN_TIMEOUT_MS}ms`);
    let report;
    try {
      report = JSON.parse(await readFile(outPath, "utf8"));
    } catch {
      report = undefined;
    }
    return { code, output, report };
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

function runInterrupted(signal, args) {
  let sent = false;
  return runCli([...args, interruptedDir], {
    onOutput: (output, child) => {
      if (sent || !/target pid \d+/.test(output)) return;
      sent = true;
      child.kill(signal);
    },
  });
}

const targetPids = (output) => [...output.matchAll(/target pid (\d+)/g)].map((match) => match[1]);

async function isRunning(pid) {
  const spawnOption = targetArgs.findIndex((arg) => arg === "-f" || arg === "--file");
  const { code } = await runCli([path.join(abortedRunDir, "survivor.test.ts")], { target: [...targetArgs.toSpliced(spawnOption, 2), "-p", pid] });
  return code === 0;
}

function findTest(report, name) {
  const visit = (node) => (node.name === name && !node.children ? node : (node.children ?? []).map(visit).find(Boolean));
  return report.testSuitesResults.map((suite) => suite.testResult && visit(suite.testResult)).find(Boolean);
}

const cases = [
  [
    "a blocked agent thread aborts the run, blames its test and reports the rest as not run",
    async () => {
      const { code, output, report } = await runCli([path.join(abortedRunDir, "blocked.test.ts")]);
      assert.notEqual(code, 0, "expected a non-zero exit code");
      assert.match(output, /Run aborted \(timeout\)/);
      assert.equal(report.aborted?.reason, "timeout");
      assert.equal(findTest(report, "passes before the block")?.status, "passed");
      assert.equal(findTest(report, "blocks the agent thread")?.failureReason, "timeout");
      assert.equal(report.incomplete, 1);
      assert.deepEqual([report.total, report.passed, report.failed], [3, 1, 2]);
    },
  ],
  [
    "a target that dies mid-test is reported as a crash of that test",
    async () => {
      const { code, output, report } = await runCli([path.join(abortedRunDir, "crash.test.ts")]);
      assert.notEqual(code, 0, "expected a non-zero exit code");
      assert.match(output, /Run aborted \(crashed\)/);
      assert.equal(report.aborted?.reason, "crashed");
      assert.equal(findTest(report, "kills the target")?.failureReason, "crashed");
      assert.equal(report.incomplete, 1);
      assert.deepEqual([report.total, report.passed, report.failed], [3, 1, 2]);
    },
  ],
  [
    "--isolate runs every file in its own target, so the others survive a blocked or crashed one",
    async () => {
      const { code, report } = await runCli(["--isolate", abortedRunDir]);
      assert.notEqual(code, 0, "expected a non-zero exit code");
      assert.equal(findTest(report, "passes in its own target")?.status, "passed");
      assert.equal(findTest(report, "blocks the agent thread")?.failureReason, "timeout");
      assert.equal(findTest(report, "kills the target")?.failureReason, "crashed");
      assert.deepEqual([report.total, report.passed, report.failed, report.incomplete], [7, 3, 4, 2]);
    },
  ],
  [
    "--pause keeps the target paused until fridaTest.resume()",
    async () => {
      const { code, report } = await runCli(["--pause", path.join(fixtures, "pause")]);
      assert.equal(code, 0, "expected exit code 0");
      assert.equal(findTest(report, "resumes the target")?.status, "passed");
    },
  ],
  [
    "a target that dies after the last test fails the run",
    async () => {
      const { code, output, report } = await runCli([path.join(fixtures, "late-crash")]);
      assert.equal(code, 1);
      assert.match(output, / FAIL {2}1 test\(s\) failed/);
      assert.equal(report.aborted?.reason, "crashed");
      assert.deepEqual(
        report.testSuitesResults.map((suite) => [suite.name, suite.status]),
        [
          ["late crash", "passed"],
          ["(run did not finish)", "failed"],
        ],
      );
    },
  ],
  [
    "Ctrl+C and SIGTERM end the run and leave the target as the options say",
    async () => {
      for (const [signal, args, expectedCode, survives] of [
        ["SIGINT", [], 130, true],
        ["SIGTERM", ["--kill-on-exit"], 143, false],
        ["SIGINT", ["--isolate"], 130, false],
      ]) {
        const { code, output, report } = await runInterrupted(signal, args);
        const run = `${signal} with ${JSON.stringify(args)}`;
        assert.equal(code, expectedCode, run);
        assert.equal(report, undefined, `${run} must not write a report`);
        const pids = targetPids(output);
        assert.equal(pids.length, 1, `${run} must not start another file`);
        assert.equal(await isRunning(pids[0]), survives, `${run}: the target ${survives ? "goes on" : "is gone"}`);
      }
    },
  ],
  [
    "-t ends a run with --isolate before the next file",
    async () => {
      const { code, output } = await runCli(["-t", "6", "--isolate", interruptedDir]);
      assert.equal(code, 1);
      assert.match(output, /Test execution timed out after 6 second\(s\)/);
      assert.ok(targetPids(output).length <= 1, "only the first file may have started");
    },
  ],
  [
    "a closed stdout ends the run with exit code 1 and no stack trace",
    async () => {
      const { code, output } = await runCli([interruptedDir], { onStart: (child) => child.stdout.destroy() });
      assert.equal(code, 1);
      assert.match(output, /Can't write to stdout/);
      assert.doesNotMatch(output, /node:|^\s+at /m);
    },
  ],
];

if (!targetArgs.includes("-f") && !targetArgs.includes("--file")) {
  console.error("Usage: node tests/integration/cli/aborted-run.mjs <frida-test device options> -f <target>, e.g. -U -f com.android.settings");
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
    console.log(cliOutput.replace(/\n$/, "").replace(/^/gm, "    | "));
  }
}

console.log(`\n${cases.length - failed} of ${cases.length} aborted-run CLI checks passed`);
process.exitCode = failed > 0 ? 1 : 0;
