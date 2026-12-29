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
const timeLimitDir = path.join(fixtures, "time-limit");
const targetArgs = process.argv.slice(2);
// The fixtures' steps answer within milliseconds, so the checks don't wait frida-test's 5 s before they call an agent blocked.
const WATCHDOG_GRACE_MS = 1000;
// Well past the watchdog (300ms test timeout + grace) plus cleanup, well short of the 600s default -t.
const RUN_TIMEOUT_MS = 120_000;
const ATTACH_ATTEMPTS = 3;
// Unloading Frida's agent from an app that is still starting can crash the app.
const APP_START_MS = 2000;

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

function runInterrupted(signal, args, { testPath = interruptedDir, when = /target pid \d+/, delayMs = 0 } = {}) {
  let sent = false;
  return runCli([...args, testPath], {
    onOutput: (output, child) => {
      if (sent || !when.test(output)) return;
      sent = true;
      setTimeout(() => child.kill(signal), delayMs);
    },
  });
}

const targetPids = (output) => [...output.matchAll(/target pid (\d+)/g)].map((match) => match[1]);

async function isRunning(pid) {
  const spawnOption = targetArgs.findIndex((arg) => arg === "-f" || arg === "--file");
  const target = [...targetArgs.toSpliced(spawnOption, 2), "-p", pid];
  // Only these two outcomes tell whether the target runs: Frida's attach can also time out while it does.
  for (let attempt = 0; attempt < ATTACH_ATTEMPTS; attempt++) {
    const { code, output } = await runCli([path.join(abortedRunDir, "survivor.test.ts")], { target });
    if (code === 0) return true;
    if (/Unable to find process with pid/.test(output)) return false;
  }
  assert.fail(`can't tell whether process ${pid} runs: ${ATTACH_ATTEMPTS} attempts to attach to it failed`);
}

// By PID, as Android starts some apps again by itself, e.g. for a content provider or a broadcast.
async function assertNoSpawnedTargetIsLeft(output, run) {
  const spawned = [...output.matchAll(/Spawned .* \(pid (\d+)\)/g)].map((match) => match[1]);
  assert.equal(spawned.length, output.match(/Spawning .*\.\.\./g)?.length ?? 0, `${run}: every spawn ended before frida-test did`);
  for (const pid of spawned) assert.equal(await isRunning(pid), false, `${run}: the target ${pid} is gone`);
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
      for (const [signal, args, expectedCode, survives, delayMs] of [
        ["SIGINT", [], 130, true, APP_START_MS],
        ["SIGTERM", ["--kill-on-exit"], 143, false, 0],
        ["SIGINT", ["--isolate"], 130, false, 0],
      ]) {
        const { code, output, report } = await runInterrupted(signal, args, { delayMs });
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
    "Ctrl+C with --isolate leaves no target behind, also while one is spawned or killed",
    async () => {
      const testPath = path.join(abortedRunDir, "survivor.test.ts");
      for (const delayMs of [0, 5]) {
        const { code, output } = await runInterrupted("SIGINT", ["--isolate", "-v"], { testPath, when: /Test suite "survivor" finished/, delayMs });
        assert.equal(code, 130);
        assert.equal(await isRunning(targetPids(output)[0]), false, `${delayMs} ms after the last test: the target is gone`);
      }
      for (const delayMs of [300, 600, 900, 1200]) {
        const { code, output } = await runInterrupted("SIGINT", ["--isolate", "-v"], { when: /Running .* in a fresh target process/, delayMs });
        assert.equal(code, 130);
        await assertNoSpawnedTargetIsLeft(output, `${delayMs} ms after the start`);
      }
    },
  ],
  [
    "-t ends a run as an aborted one that names the running test and what didn't run, also with --isolate",
    async () => {
      for (const args of [
        ["-t", "3"],
        ["-t", "12", "--isolate"],
      ]) {
        const { code, output, report } = await runCli([...args, "--kill-on-exit", timeLimitDir]);
        const run = JSON.stringify(args);
        assert.equal(code, 1, run);
        assert.match(output, /Run aborted \(timeout\): Test execution timed out after \d+ second\(s\)/, run);
        assert.equal(report.aborted?.reason, "timeout", run);
        assert.equal(findTest(report, "passes before the time limit")?.status, "passed", run);
        assert.equal(findTest(report, "waits for the time limit")?.failureReason, "timeout", run);
        assert.match(report.testSuitesResults[2].name, /^not run$|cNotRun\.test\.ts$/, run);
        assert.equal(report.testSuitesResults[2].testResult.failureReason, "incomplete", run);
        assert.deepEqual([report.total, report.passed, report.failed, report.skipped, report.incomplete], [5, 1, 3, 1, 2], run);
        assert.equal(await isRunning(targetPids(output)[0]), false, `${run}: the target is gone`);
      }
    },
  ],
  [
    "-t doesn't wait long for a blocked agent",
    async () => {
      let abortedAt;
      const { code, output, report } = await runCli(["-t", "3", "--timeout-factor", "200", path.join(abortedRunDir, "blocked.test.ts")], {
        onOutput: (text) => {
          if (text.includes(" FAIL ")) abortedAt ??= performance.now();
        },
      });
      const tookMs = performance.now() - abortedAt;
      assert.equal(code, 1);
      assert.match(report.aborted?.message, /^Test execution timed out/);
      assert.equal(findTest(report, "blocks the agent thread")?.failureReason, "timeout");
      assert.match(output, /The agent can't be unloaded: killing the target/);
      assert.ok(tookMs < 12_000, `the cleanup took ${tookMs} ms`);
    },
  ],
  [
    "a message that frida-test can't process fails the run, which cleans up",
    async () => {
      const { code, output, report } = await runCli(["--kill-on-exit", path.join(fixtures, "unusable-message")]);
      assert.equal(code, 1);
      assert.match(output, /The agent sent a message that frida-test can't process/);
      assert.doesNotMatch(output, /node:|^\s+at /m);
      assert.equal(report, undefined);
      assert.equal(await isRunning(targetPids(output)[0]), false, "the target is gone");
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
