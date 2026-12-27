#!/usr/bin/env node
import { appendFile, readFile } from "node:fs/promises";

const usage = `
  Usage: node .github/scripts/summarize-test-results.mjs <report> <title>

  Renders the JSON report of \`frida-test -o <report>\` as Markdown. In GitHub Actions it writes to $GITHUB_STEP_SUMMARY,
  links each failed test to its source line and annotates that line with the failure. Exits with 1 unless the report
  shows a run that passed.
`;

const PASSED = "✅ Passed";
const ICONS = { passed: "✅", failed: "❌", skipped: "⏭️" };
// Failure output beyond this is cut so the summary stays below GitHub's 1 MiB limit.
const MAX_ERROR_CHARS = 4000;

function collectTests(report) {
  const tests = [];
  const walk = (group, result, prefix) => {
    const names = result.name ? [...prefix, result.name] : prefix;
    if (result.children?.length) {
      for (const child of result.children) {
        walk(group, child, names);
      }
      return;
    }
    tests.push({ group, name: names.join(" › ") || group, status: result.status, durationMs: result.durationMs ?? 0 });
  };
  for (const suite of report.testSuitesResults ?? []) {
    const result = suite.testResult;
    if (!result) {
      tests.push({ group: suite.name, name: suite.name, status: suite.status, durationMs: 0 });
    } else if (result.children?.length) {
      // The suite's root result is the file itself, so its name is not repeated per test.
      for (const child of result.children) {
        walk(suite.name, child, []);
      }
    } else {
      walk(suite.name, result, []);
    }
  }
  return tests;
}

const FAILED_WITH_PARENT = /^parent suite "[^]*" failed before this test could run$/;

const failedWithParent = (result) => FAILED_WITH_PARENT.test(result.error?.message ?? "");

function failedLeaves(result) {
  if (result.children?.length) {
    return result.children.flatMap(failedLeaves);
  }
  return result.status === "failed" ? [result] : [];
}

function collectFailures(report) {
  const failures = [];
  // A describe() with an error of its own stands for its tests, which all carry the same generated error, but not for its hooks.
  const walk = (path, result, parentFailed = false) => {
    const children = result.children ?? [];
    const failedWithIt = failedLeaves(result).filter(failedWithParent);
    const hasOnlyThese = !children.length || !result.error;
    if (parentFailed && hasOnlyThese && failedWithIt.length === failedLeaves(result).length) {
      return;
    }
    const failedItself = !children.length || Boolean(result.error);
    if (failedItself) {
      failures.push({
        path,
        message: [failureText(result), children.length && failedWithIt.length ? `${failedWithIt.length} test(s) of it failed with it` : ""]
          .filter(Boolean)
          .join("\n"),
        location: result.location,
        output: (result.output ?? []).map((entry) => `${entry.level}: ${entry.text}`).join("\n"),
      });
    }
    for (const child of children.filter((entry) => entry.status === "failed")) {
      walk([...path, child.name], child, parentFailed || failedItself);
    }
  };
  for (const suite of (report.testSuitesResults ?? []).filter((entry) => entry.status === "failed")) {
    const found = failures.length;
    walk([suite.name], suite.testResult ?? {});
    if (failures.length === found) {
      failures.push({ path: [suite.name], message: "The suite failed, but none of its tests did", output: "" });
    }
  }
  return failures;
}

function failureText(result) {
  const error = result.error ?? {};
  const message = error.message ?? "";
  const stack = error.stack ?? "";
  // The stack repeats the message, e.g. `Error: Expected ... to equal ...\n    at ...`.
  const frames = message && stack.includes(message) ? stack.slice(stack.indexOf(message) + message.length).replace(/^\n+/, "") : stack;
  const parts = [];
  if (result.failureReason) {
    parts.push(`frida-test: ${result.failureReason}`);
  }
  parts.push(message);
  if (typeof error.expected === "string" && typeof error.actual === "string") {
    parts.push(`Expected:\n${error.expected}\nReceived:\n${error.actual}`);
  }
  parts.push(frames);
  return parts.filter(Boolean).join("\n");
}

function escapeHtml(text) {
  // All of these texts stand on one line, and a line break in one could start a heading or a table row of its own.
  return text
    .replace(/\s*[\r\n]+\s*/g, " ")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function formatDuration(ms) {
  if (ms < 1000) {
    return `${Math.round(ms)} ms`;
  }
  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(2)} s`;
  }
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

function codeBlock(text) {
  const cut = text.length > MAX_ERROR_CHARS ? `${text.slice(0, MAX_ERROR_CHARS)}\n… (truncated, see the uploaded test results)` : text;
  const longestRun = Math.max(2, ...[...cut.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longestRun + 1);
  return `${fence}text\n${cut}\n${fence}`;
}

function sourceLink(location) {
  const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repo, GITHUB_SHA: sha } = process.env;
  const label = `<code>${escapeHtml(location.file)}:${location.line}</code>`;
  if (server && repo && sha) {
    return `<a href="${server}/${repo}/blob/${sha}/${encodeURI(location.file)}#L${location.line}">${label}</a>`;
  }
  return label;
}

function annotation(failure) {
  // Test names and messages come from the test file: unescaped, a line break in them could start a workflow command.
  const escapeData = (text) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  const escapeProperty = (text) => escapeData(text).replaceAll(":", "%3A").replaceAll(",", "%2C");
  const message = failure.message.length > MAX_ERROR_CHARS ? `${failure.message.slice(0, MAX_ERROR_CHARS)}\n…` : failure.message;
  const title = escapeProperty(failure.path.join(" › "));
  return `::error file=${escapeProperty(failure.location.file)},line=${failure.location.line},title=${title}::${escapeData(message)}`;
}

function verdictOf(report, failures) {
  if (failures.length > 0 || report.failed > 0 || report.aborted) {
    return "❌ Failed";
  }
  return report.total > 0 ? PASSED : "❌ No tests";
}

function render(report, failures, verdict, title) {
  const tests = collectTests(report);
  const count = (status) => tests.filter((test) => test.status === status).length;
  const out = [`## ${title}: ${verdict}`, ""];
  out.push("| Total | ✅ Passed | ❌ Failed | ⏭️ Skipped | ⏱️ Duration |", "| ---: | ---: | ---: | ---: | ---: |");
  out.push(`| ${tests.length} | ${count("passed")} | ${count("failed")} | ${count("skipped")} | ${formatDuration(report.durationMs ?? 0)} |`, "");
  if (report.aborted) {
    out.push(
      `⚠️ The run was aborted (${report.aborted.reason}: ${escapeHtml(String(report.aborted.message))}), ${report.incomplete ?? 0} tests did not run.`,
      "",
    );
  }

  if (failures.length > 0) {
    out.push("### Failures", "");
    for (const { path, message, location, output } of failures) {
      const [group, ...names] = path.map(escapeHtml);
      out.push(`<details><summary>❌ ${[`<code>${group}</code>`, ...names].join(" › ")}</summary>`, "");
      if (location) {
        out.push(sourceLink(location), "");
      }
      out.push(codeBlock(message || "(no details)"), "");
      if (output) {
        out.push("Logged:", "", codeBlock(output), "");
      }
      out.push("</details>", "");
    }
  }

  out.push("### All tests", "");
  for (const [group, groupTests] of Map.groupBy(tests, (test) => test.group)) {
    const passed = groupTests.filter((test) => test.status === "passed").length;
    const icon = groupTests.some((test) => test.status === "failed") ? "❌" : "✅";
    const duration = formatDuration(groupTests.reduce((sum, test) => sum + test.durationMs, 0));
    out.push(`<details><summary>${icon} <code>${escapeHtml(group)}</code> (${passed}/${groupTests.length} passed, ${duration})</summary>`, "");
    out.push("| | Test | Duration |", "| --- | --- | ---: |");
    for (const test of groupTests) {
      out.push(`| ${ICONS[test.status] ?? "❔"} | ${escapeHtml(test.name).replaceAll("|", "\\|")} | ${formatDuration(test.durationMs)} |`);
    }
    out.push("", "</details>", "");
  }
  return out.join("\n");
}

async function readReport(reportPath) {
  try {
    const report = JSON.parse(await readFile(reportPath, "utf8"));
    return Array.isArray(report?.testSuitesResults) ? report : null;
  } catch {
    return null;
  }
}

async function main() {
  const [reportPath, title] = process.argv.slice(2);
  if (!reportPath || !title) {
    console.error(usage);
    process.exitCode = 2;
    return;
  }

  const report = await readReport(reportPath);
  let failures = [];
  let markdown;
  if (report) {
    failures = collectFailures(report);
    const verdict = verdictOf(report, failures);
    markdown = render(report, failures, verdict, title);
    process.exitCode = verdict === PASSED ? 0 : 1;
  } else {
    markdown = `## ${title}: ❌ No results\n\n\`${reportPath}\` is missing or not a complete report, the tests did not run to completion.\n`;
    process.exitCode = 1;
  }

  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryFile) {
    console.log(markdown);
    return;
  }
  await appendFile(summaryFile, `${markdown}\n`, "utf8");
  for (const failure of failures.filter(({ location }) => location)) {
    console.log(annotation(failure));
  }
}

await main();
