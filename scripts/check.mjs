#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const usage = `
  Usage: node scripts/check.mjs [-l] [check...]

  Runs the static checks of frida-test, all of them without arguments, and prints one line per check.
  A failed check prints its output and its command. No check runs tests or needs a device.

  Options:
    -l, --list                      List the checks
    -h, --help                      Show this help message
`;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EM_DASH = "\u2014";
const TEXT_FILE = /\.(ts|mts|js|mjs|json|jsonc|md|ya?ml|sh|py)$|(^|\/)(Makefile|Dockerfile|\.[a-z]+rc|\.gitignore|\.prettierignore)$/;
const IMPORT_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g;
const AGENT_RUNTIME_PACKAGES = ["frida-test/protocol.js"];

// --no-install: without node_modules, npx would download another version of the tool and check with that.
const CHECKS = {
  build: { about: "compile src/host/ (tsc -b)", command: ["npx", "--no-install", "tsc", "-b"] },
  "typecheck-tests": {
    about: "type check tests/unit/, which @swc/jest runs unchecked",
    after: "build",
    command: ["npx", "--no-install", "tsc", "-p", "tests/unit/tsconfig.json"],
  },
  "typecheck-agent": {
    about: "type check src/agent-runtime/, which the bundler compiles unchecked",
    command: ["npx", "--no-install", "tsc", "-p", "tsconfig.agent-runtime.json"],
  },
  prettier: { about: "formatting of all files (npm run format fixes it)", command: ["npx", "--no-install", "prettier", "--check", "."] },
  conventions: { about: "rules of AGENTS.md that no other tool checks: runtime boundaries and em dashes", run: checkConventions },
  "compile-suites": {
    about: "compile src/agent-runtime/ and tests/integration/suites/ with frida-compile",
    after: "build",
    run: compileSuites,
  },
};

function runCommand(command) {
  return new Promise((resolve) => {
    const child = spawn(command[0], command.slice(1), { cwd: root, shell: process.platform === "win32" });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", (error) => resolve({ ok: false, output: String(error), command }));
    child.on("close", (code) => resolve({ ok: code === 0, output, command }));
  });
}

async function compileSuites() {
  const outDir = await mkdtemp(path.join(tmpdir(), "frida-test-check-"));
  try {
    return await runCommand([process.execPath, "bin/frida-test-compile.js", "tests/integration/suites", "-o", path.join(outDir, "agent.js")]);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

async function sourceFiles(dir) {
  const entries = await readdir(path.join(root, dir), { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && /\.(ts|mts|js|mjs)$/.test(entry.name))
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).replaceAll(path.sep, "/"));
}

async function importsOf(file) {
  const source = await readFile(path.join(root, file), "utf8");
  return [...source.matchAll(IMPORT_SPECIFIER)].map((match) => match[1]);
}

async function checkConventions() {
  const problems = [];

  for (const file of await sourceFiles("src/agent-runtime")) {
    for (const specifier of await importsOf(file)) {
      if (!specifier.startsWith(".") && !AGENT_RUNTIME_PACKAGES.includes(specifier)) {
        problems.push(
          `${file}: imports "${specifier}", but the agent runtime runs in GumJS and may only import its own files and ${AGENT_RUNTIME_PACKAGES.join(", ")}`,
        );
      }
    }
  }

  for (const specifier of await importsOf("src/host/protocol.ts")) {
    problems.push(`src/host/protocol.ts: imports "${specifier}", but the wire protocol is shared with the agent and imports nothing`);
  }

  for (const file of await sourceFiles("tests/integration")) {
    if ((await importsOf(file)).includes("@jest/globals")) {
      problems.push(`${file}: imports "@jest/globals", but integration tests use the globals of frida-test`);
    }
  }

  const { stdout } = await promisify(execFile)("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root });
  for (const file of stdout.split("\0").filter((name) => TEXT_FILE.test(name) && name !== "package-lock.json")) {
    const lines = (await readFile(path.join(root, file), "utf8").catch(() => "")).split("\n");
    lines.forEach((line, index) => {
      if (line.includes(EM_DASH)) {
        problems.push(`${file}:${index + 1}: has an em dash; use a colon, a comma, parentheses or a hyphen`);
      }
    });
  }

  return { ok: problems.length === 0, output: problems.join("\n"), command: ["node", "scripts/check.mjs", "conventions"] };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("-h") || args.includes("--help")) {
    console.log(usage);
    return;
  }
  if (args.includes("-l") || args.includes("--list")) {
    for (const [name, check] of Object.entries(CHECKS)) {
      console.log(`${name.padEnd(16)} ${check.about}`);
    }
    return;
  }
  const unknown = args.filter((name) => !(name in CHECKS));
  if (unknown.length > 0) {
    console.error(`Unknown check: ${unknown.join(", ")}\n${usage}`);
    process.exitCode = 2;
    return;
  }

  const selected = args.length > 0 ? args : Object.keys(CHECKS);
  const running = new Map();
  for (const name of selected) {
    const check = CHECKS[name];
    const start = async () => {
      await running.get(check.after);
      const started = Date.now();
      const result = await (check.run ? check.run() : runCommand(check.command));
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      console.log(`${result.ok ? "ok    " : "FAILED"}  ${name} (${seconds} s)`);
      return result;
    };
    running.set(name, start());
  }

  const failed = (await Promise.all(running.values())).filter((result) => !result.ok);
  for (const result of failed) {
    console.log(`\n$ ${result.command.join(" ")}\n${result.output.trimEnd()}`);
  }
  process.exitCode = failed.length > 0 ? 1 : 0;
}

await main();
