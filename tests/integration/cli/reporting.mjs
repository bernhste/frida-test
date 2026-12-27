#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const cliPath = process.env.FRIDA_TEST_CLI ?? path.join(repoRoot, "bin", "frida-test.js");
const fixture = path.join("tests", "integration", "cli", "fixtures", "reporting", "reporting.test.ts");
const timeoutFactorDir = path.join("tests", "integration", "cli", "fixtures", "timeout-factor");
const callbackErrors = path.join("tests", "integration", "cli", "fixtures", "callback-errors", "callbackErrors.test.ts");
const targetArgs = process.argv.slice(2);
const RUN_TIMEOUT_MS = 120_000;

let cliOutput = "";

async function runCli(args, env = {}) {
  const outDir = await mkdtemp(path.join(tmpdir(), "frida-test-cli-"));
  const outPath = path.join(outDir, "report.json");
  try {
    const { code, stdout, stderr } = await runCliTo(outPath, args, env);
    const report = JSON.parse(await readFile(outPath, "utf8"));
    return { code, stdout, stderr, report };
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

async function runCliTo(outPath, args, env = {}) {
  const child = spawn(process.execPath, [cliPath, ...targetArgs, "-o", outPath, ...args], {
    cwd: repoRoot,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, FRIDA_TEST_REPORTER: "", FRIDA_TEST_TIMEOUT_FACTOR: "", FORCE_COLOR: "0", ...env },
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
  return { code, stdout, stderr };
}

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
      assert.match(stdout, /- Expected\n\s*\+ Received/);
      assert.match(stdout, /-\s+"c",\n\s*\+\s+"b",/);
      assert.match(stdout, /fails with a diff \(\d+ms\)\n\s+Error: Expected \{/, "the error follows its test's line");
      assert.doesNotMatch(stderr, /Expected|Received/, "stderr is left to frida-test's own warnings");

      const values = findTest(report, "diffs only what toEqual compares");
      assert.equal(values.error.expected, '{\n  type: "int",\n  value: 43,\n}');
      assert.equal(values.error.actual, '{\n  type: "int",\n  value: 42,\n}');
      assert.doesNotMatch(stdout, /name: undefined/, "the diff must not show the undefined property toEqual ignores");

      const testFrame = new RegExp(`^\\s+at .*?\\(?${fixture.replace(/[.\\/]/g, "\\$&")}:10:\\d+\\)?$`, "m");
      assert.match(failed.error.stack, testFrame, `error.stack:\n${failed.error.stack}`);
      assert.doesNotMatch(failed.error.stack, /\(\.\.\/|at \.\.\//, `no frame may keep a source-map path:\n${failed.error.stack}`);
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
  [
    "--reporter failures prints the failed tests with their error and output, the summary, and nothing about the others",
    async () => {
      const { code, stdout, report } = await runCli([fixture, "--reporter", "failures"]);
      assert.equal(code, 1, "expected exit code 1: a test fails on purpose");
      assert.deepEqual([report.total, report.passed, report.failed], [4, 2, 2], "the JSON report is the one of the pretty reporter");
      assert.deepEqual(findTest(report, "logs from the test").output, [
        { level: "info", text: "before each" },
        { level: "warning", text: "from the test" },
      ]);

      assert.match(stdout, /^❌ Reporting › SSL › fails with a diff \(\d+ms\)\n {2}Error: Expected \{/m);
      assert.match(stdout, /^ {2}- Expected\n {2}\+ Received$/m);
      const testFrame = new RegExp(`^\\s+at .*?\\(?${fixture.replace(/[.\\/]/g, "\\$&")}:10:\\d+\\)?$`, "m");
      assert.match(stdout, testFrame);
      assert.match(stdout, /^ {2}Output:\n {4}before each\n\n/m, "a failed test's output follows its error");
      assert.match(stdout, /^❌ Values › diffs only what toEqual compares \(\d+ms\)$/m);
      assert.doesNotMatch(stdout, /Test suite|Test Suites|logs from the test|from the test|other beforeAll|is filtered out by name/);
      assert.equal(stdout.split("before each").length, 2, "the output of the test that passed is not printed");
      assert.match(
        stdout,
        /\nSummary\n {2}Suites: {3}1 passed, 2 failed, 3 total\n {2}Tests: {4}2 passed, 2 failed, 4 total\n {2}Duration: [\d.]+m?s\n\n FAIL {2}2 test\(s\) failed\n\n$/,
      );
    },
  ],
  [
    "FRIDA_TEST_REPORTER=failures prints only the summary of a run that passes, also with -g",
    async () => {
      const { code, stdout } = await runCli([fixture, "-g", "reporting .* test$"], { FRIDA_TEST_REPORTER: "failures" });
      assert.equal(code, 0, "expected exit code 0: the failing tests are filtered out");
      assert.match(
        stdout,
        /^Summary\n {2}Suites: {3}1 passed, 2 skipped, 3 total\n {2}Tests: {4}1 passed, 3 skipped, 4 total\n {2}Duration: [\d.]+m?s\n\n PASS {2}All tests passed\n\n$/,
      );
    },
  ],
  [
    "an error in a callback fails the test or hook that was running, in every report",
    async () => {
      const { code, stdout, report } = await runCli([callbackErrors, "--reporter", "ndjson"]);
      assert.equal(code, 1);
      assert.deepEqual([report.total, report.passed, report.failed], [6, 1, 5]);
      const failures = {
        "Callbacks › beforeAll hook": "Uncaught in a callback: in beforeAll",
        "Callbacks › passes on its own": "Uncaught in a callback: in the test",
        "Callbacks › fails on its own": "Expected 1 to be 2",
        "Callbacks › calls a NativeCallback that throws": "Uncaught in a callback: in a NativeCallback",
        "afterAll hook": "Uncaught in a callback: in the top-level afterAll",
      };
      const records = stdout
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line));
      const failed = records.filter((record) => record.type === "test" && record.status === "failed");
      assert.deepEqual(new Map(failed.map((record) => [record.path.join(" › "), record.error.message])), new Map(Object.entries(failures)));
      assert.equal(records.at(-1).failed, 5);
      assert.deepEqual(
        report.testSuitesResults.map((suite) => [suite.name, suite.status]),
        [
          ["Callbacks", "failed"],
          ["afterAll hook", "failed"],
        ],
      );
      const frame = `${callbackErrors}:5:`;
      const { error } = findTest(report, "passes on its own");
      assert.ok(error.stack.includes(frame), `error.stack:\n${error.stack}`);
      const both = findTest(report, "fails on its own").error;
      assert.equal(both.matcher, "toBe");
      assert.match(both.stack, /Expected 1 to be 2[^]*\n\nError: Uncaught in a callback: besides the failure\n/);

      const { stdout: printed } = await runCli([callbackErrors, "--reporter", "failures"]);
      for (const [name, message] of Object.entries(failures)) {
        assert.ok(new RegExp(`^❌ ${name} \\(\\d+ms\\)\n {2}Error: ${message}$`, "m").test(printed), `${name} is printed with its error`);
      }
      assert.match(printed, /\n FAIL {2}5 test\(s\) failed\n\n$/);
    },
  ],
  [
    "a run in which -g skips everything passes, but doesn't say that tests passed",
    async () => {
      const { code, stdout, report } = await runCli([fixture, "-g", "no test has this name"]);
      assert.equal(code, 0);
      assert.deepEqual([report.total, report.skipped], [4, 4]);
      assert.match(stdout, /\n SKIP {2}No test ran, 4 skipped\n\n$/);
    },
  ],
  [
    "--reporter wins over FRIDA_TEST_REPORTER, and an unknown value of either is rejected",
    async () => {
      const { code, stdout } = await runCli([fixture, "--reporter", "pretty"], { FRIDA_TEST_REPORTER: "failures" });
      assert.equal(code, 1);
      assert.match(stdout, /Test suite "Reporting" failed/);
      assert.match(stdout, /logs from the test \(\d+ms\)/);

      for (const [args, env, source] of [
        [["--reporter", "short"], {}, "--reporter"],
        [[], { FRIDA_TEST_REPORTER: "short" }, "FRIDA_TEST_REPORTER"],
      ]) {
        const rejected = await runCli([fixture, ...args], env).catch((error) => error);
        assert.ok(rejected instanceof Error, `${source}=short must not run the tests`);
        assert.ok(cliOutput.includes(`Invalid ${source} "short": must be one of pretty, ndjson, failures`), `the error names ${source}`);
      }
    },
  ],
  [
    "--timeout-factor and FRIDA_TEST_TIMEOUT_FACTOR multiply a test's timeout, also with --isolate and -g",
    async () => {
      for (const [args, env, timeoutMs] of [
        [[], {}, 100],
        [["--timeout-factor", "1.5"], { FRIDA_TEST_TIMEOUT_FACTOR: "10" }, 150],
      ]) {
        const { code, report } = await runCli([timeoutFactorDir, ...args], env);
        assert.equal(code, 1, "expected exit code 1: the test takes longer than its timeout");
        const slow = findTest(report, "takes 200 ms");
        assert.equal(slow.failureReason, "timeout");
        assert.equal(slow.error.message, `Test "takes 200 ms" timed out after ${timeoutMs}ms`);
      }

      for (const [args, env] of [
        [["--timeout-factor", "10"], {}],
        [[], { FRIDA_TEST_TIMEOUT_FACTOR: "10" }],
        [["--isolate", "-g", "takes 200 ms", "--timeout-factor", "10"], {}],
      ]) {
        const { code, report } = await runCli([timeoutFactorDir, ...args], env);
        assert.equal(code, 0, `expected exit code 0 with ${JSON.stringify({ args, env })}`);
        assert.equal(findTest(report, "takes 200 ms").status, "passed");
      }
    },
  ],
  [
    "-o creates the folder of the report, never leaves an earlier report behind, and rejects a folder before the run",
    async () => {
      const outDir = await mkdtemp(path.join(tmpdir(), "frida-test-cli-"));
      try {
        const outPath = path.join(outDir, "new", "report.json");
        await runCliTo(outPath, [timeoutFactorDir]);
        assert.ok(existsSync(outPath));
        const { code } = await runCliTo(outPath, [path.join("tests", "integration", "cli", "fixtures", "load-error")]);
        assert.equal(code, 1);
        assert.ok(!existsSync(outPath), "the report of the first run must not look like the one of the run that died");

        const rejected = await runCliTo(path.dirname(outPath), [timeoutFactorDir]);
        assert.equal(rejected.code, 1);
        assert.match(rejected.stderr, /it is a folder/);
        assert.doesNotMatch(rejected.stdout, /takes 200 ms/);
      } finally {
        await rm(outDir, { recursive: true, force: true });
      }
    },
  ],
  [
    "a folder without test files fails, also with --isolate",
    async () => {
      const outDir = await mkdtemp(path.join(tmpdir(), "frida-test-cli-"));
      try {
        for (const args of [[], ["--isolate"]]) {
          const { code, stderr } = await runCliTo(path.join(outDir, "report.json"), [outDir, ...args]);
          assert.equal(code, 1);
          assert.match(stderr, /No \*\.test\.ts file found/);
        }
      } finally {
        await rm(outDir, { recursive: true, force: true });
      }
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
    console.log(cliOutput.replace(/\n$/, "").replace(/^/gm, "    | "));
  }
}

console.log(`\n${cases.length - failed} of ${cases.length} reporting CLI checks passed`);
process.exitCode = failed > 0 ? 1 : 0;
