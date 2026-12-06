#!/usr/bin/env node
// CLI integration checks, against a real Frida target spawned with -f, that frida-test:
// - with -g/--test-name-pattern, runs only the tests whose full name matches, and skips the hooks of the others,
// - with --reporter ndjson, streams one JSON record per line to stdout, and prints for people to stderr,
// - reports where each test was declared and what it logged, in the records and the JSON report,
// - reports the expected and received values of a failed comparison, without the undefined properties toEqual ignores,
//   and prints their diff with the results to stdout, under the failed test,
// - reports and prints error stacks with paths relative to the current directory, like `location.file`, and prints a
//   failure's message only once.
//
// Usage: node tests/integration/cli/reporting.mjs <frida-test device options> -f <target>
//   -U -f com.android.settings   Android device or emulator (npm run test:integration:cli:android)
//
// Needs the host CLI to be built (npm run build).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const cliPath = path.join(repoRoot, "bin", "frida-test.js");
const fixture = path.join("tests", "integration", "cli", "fixtures", "reporting", "reporting.test.ts");
const targetArgs = process.argv.slice(2);
const RUN_TIMEOUT_MS = 120_000;

/** What the frida-test runs of the current check printed (stdout and stderr), shown if the check fails. */
let cliOutput = "";

/** Runs the CLI (from the repository root) to completion; resolves with its exit code, stdout, stderr and JSON report. */
async function runCli(args) {
  const outDir = await mkdtemp(path.join(tmpdir(), "frida-test-cli-"));
  const outPath = path.join(outDir, "report.json");
  try {
    const child = spawn(process.execPath, [cliPath, ...targetArgs, "-o", outPath, ...args], {
      cwd: repoRoot,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, FORCE_COLOR: "0" },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      cliOutput += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      cliOutput += chunk;
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), RUN_TIMEOUT_MS);
    const code = await new Promise((resolve) => child.on("close", resolve));
    clearTimeout(timer);
    assert.notEqual(code, null, `frida-test did not exit within ${RUN_TIMEOUT_MS}ms`);
    const report = JSON.parse(await readFile(outPath, "utf8"));
    return { code, stdout, stderr, report };
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

/** Finds the leaf result named `name` in a suite's result tree. */
function findTest(report, name) {
  const visit = (node) => (node.name === name && !node.children ? node : (node.children ?? []).map(visit).find(Boolean));
  return report.testSuitesResults.map((suite) => suite.testResult && visit(suite.testResult)).find(Boolean);
}

const at = (line, column) => ({ file: fixture, line, column });

const cases = [
  [
    "reports where each test was declared, what it logged, and the diff of a failed comparison",
    async () => {
      const { code, stdout, stderr, report } = await runCli([fixture]);
      assert.equal(code, 1, "expected exit code 1: a test fails on purpose");
      assert.deepEqual(findTest(report, "logs from the test"), {
        name: "logs from the test",
        status: "passed",
        durationMs: findTest(report, "logs from the test").durationMs,
        location: at(5, 3),
        output: [
          { level: "info", text: "before each" },
          { level: "warning", text: "from the test" },
        ],
      });
      const failed = findTest(report, "fails with a diff");
      assert.deepEqual(failed.location, at(9, 5));
      assert.equal(failed.error.matcher, "toEqual");
      assert.equal(failed.error.expected, '{\n  host: "example.org",\n  pins: [\n    "a",\n    "c",\n  ],\n}');
      assert.equal(failed.error.actual, '{\n  host: "example.org",\n  pins: [\n    "a",\n    "b",\n  ],\n}');
      // Errors, and their diffs, are printed to stdout with the results, right under their test: CI logs merge stdout
      // and stderr in no fixed order.
      assert.match(stdout, /- Expected\n\s*\+ Received/);
      assert.match(stdout, /-\s+"c",\n\s*\+\s+"b",/);
      assert.match(stdout, /fails with a diff \(\d+ms\)\n\s+Error: Expected \{/, "the error follows its test's line");
      assert.doesNotMatch(stderr, /Expected|Received/, "stderr is left to frida-test's own warnings");

      const values = findTest(report, "diffs only what toEqual compares");
      assert.equal(values.error.expected, '{\n  type: "int",\n  value: 43,\n}');
      assert.equal(values.error.actual, '{\n  type: "int",\n  value: 42,\n}');
      assert.doesNotMatch(stdout, /name: undefined/, "the diff must not show the undefined property toEqual ignores");

      // The test's own frame in the stack has the same path as its location, in the report and in the output.
      const testFrame = new RegExp(`^\\s+at .*?\\(?${fixture.replace(/[.\\/]/g, "\\$&")}:10:\\d+\\)?$`, "m");
      assert.match(failed.error.stack, testFrame, `error.stack:\n${failed.error.stack}`);
      assert.doesNotMatch(failed.error.stack, /\(\.\.\/|at \.\.\//, `no frame may keep a source-map path:\n${failed.error.stack}`);
      // The report's stack still starts with the error's message; the output prints the message once.
      assert.ok(failed.error.stack.includes(failed.error.message), "the JSON report's stack keeps its message");
      assert.match(stdout, testFrame);
      assert.equal(stdout.split(" to equal ").length, 3, "each failure's message is printed once, not again with its stack");
    },
  ],
  [
    "-g runs only the matching tests, skips the others without running their hooks, and --reporter ndjson streams it",
    async () => {
      const { code, stdout, stderr, report } = await runCli([fixture, "-g", "reporting .* test$", "--reporter", "ndjson"]);
      assert.equal(code, 0, "expected exit code 0: the failing test is filtered out");
      assert.deepEqual([report.total, report.passed, report.skipped], [4, 1, 3]);
      assert.equal(findTest(report, "is filtered out by name")?.status, "skipped");

      const records = stdout
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line));
      assert.equal(records[0].type, "run-start");
      assert.equal(records.at(-1).type, "run-end");
      assert.deepEqual(
        records.filter((record) => record.type === "test").map((record) => [record.path.join(" › "), record.status]),
        [
          ["Reporting › logs from the test", "passed"],
          ["Reporting › SSL › fails with a diff", "skipped"],
          ["Other › is filtered out by name", "skipped"],
          ["Values › diffs only what toEqual compares", "skipped"],
        ],
      );
      const output = records.filter((record) => record.type === "output");
      assert.deepEqual(
        output.map((record) => [record.text, record.step, record.path?.join(" › ")]),
        [
          ["before each", "beforeEach", "Reporting › logs from the test"],
          ["from the test", "test", "Reporting › logs from the test"],
        ],
        "the skipped describe's beforeAll must not run",
      );
      assert.deepEqual(output[1].location, at(5, 3));
      assert.match(stderr, /Test suite "Reporting" passed/, "what people read goes to stderr");
    },
  ],
];

if (!targetArgs.includes("-f") && !targetArgs.includes("--file")) {
  console.error("Usage: node tests/integration/cli/reporting.mjs <frida-test device options> -f <target>, e.g. -U -f com.android.settings");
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

console.log(`\n${cases.length - failed} of ${cases.length} reporting CLI checks passed`);
process.exitCode = failed > 0 ? 1 : 0;
