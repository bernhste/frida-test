# AGENTS.md

`frida-test` is a Jest-inspired BDD unit and integration testing framework for Frida agents. It bundles TypeScript test suites (`*.test.ts`) together with an in-process test runtime via `frida-compile`, injects the bundle into a target process over Frida, and streams results back to the Node.js host CLI.

## Architecture & Runtime Boundaries

The codebase is split into two distinct runtimes with strict boundaries:

1. **Host CLI & Runner (`src/host/`, `bin/`)**
   - Runs on **Node.js (`>=24`, ESM)**.
   - Compiled by `tsc -b` (`npm run build`) into `dist/host/`.
   - Responsibilities: CLI argument parsing (`cli-frida-test.ts`, `cli-frida-test-compiler.ts`), recursive `*.test.ts` discovery (`collector.ts`), temporary `frida-compile` bundling under `.frida-test-cache/` (`bundler.ts`), Frida device/target resolution (`device.ts`, `target.ts`), script lifecycle & RPC execution (`runner.ts`), and console/summary/JSON/NDJSON reporting (`reporter/`).

2. **In-Process Agent Runtime (`src/agent-runtime/`)**
   - Runs **inside the instrumented target process** on Frida's GumJS runtime (not Node.js).
   - **Never import `node:*` built-ins or Node-only packages** in `src/agent-runtime/`. Only standard ES2024 features and Frida Gum globals (`send`, `rpc.exports`, `Process`, `Memory`, `Module`, `Interceptor`, `Java`, `ObjC`, etc.) are available at runtime.
   - Shipped as raw `.ts` / `.d.ts` source in the npm package (`"files"` in `package.json`) and **excluded from `tsconfig.json`**. `npm run build` does **not** compile or typecheck `src/agent-runtime/`; it is compiled by `frida-compile` when bundling test suites.
   - Preserve the `/// IMPORT TESTS SUITES ///` marker in `src/agent-runtime/agentRuntime.ts` — `src/host/bundler.ts` replaces it with static imports for each collected test file.

3. **Host-Agent Wire Protocol (`src/host/protocol.ts`)**
   - Shared contract between `src/host/` and `src/agent-runtime/` (imported in the agent via `frida-test/protocol.js`).
   - Keep `protocol.ts` pure and runtime-agnostic (no Node.js or Frida host imports).
   - Run `npm run build` after editing `protocol.ts` so `dist/host/protocol.d.ts` is regenerated before `frida-compile` consumes it.

## Two Test Layers (Do Not Mix)

The split is by what a test needs, not by how much of the tool it covers: **unit tests** are plain TypeScript run by Jest with no real Frida (Frida is mocked); **integration tests** need a real Frida target (Gum, RPC, real agent crashes and hangs, the CLI's exit code and JSON report from a real run).

| Layer | Location | Runner | Imports & Globals |
| --- | --- | --- | --- |
| **Unit tests** | `tests/unit/*.test.ts` | Jest on Node.js (`npm run test:unit`) | Explicitly `import { describe, it, expect, jest, ... } from "@jest/globals";` |
| **Integration: agent suites** | `tests/integration/suites/*.test.ts` | `frida-test` inside a target process (`npm run test:integration:suites:android`) | Start with `/// <reference types="../../../src/agent-runtime/globals.d.ts" />`, end with `export {};`, and use `frida-test` globals (`describe`, `it`/`test`, `expect`, `before*`/`after*`, `fn`, `spyOn`, `fridaTest`). **Never** import `@jest/globals`. |
| **Integration: CLI checks** | `tests/integration/cli/*.mjs` (+ `tests/integration/cli/fixtures/`) | Plain Node.js scripts that drive `bin/frida-test.js` against a real target and assert on its exit code, output and JSON report (`npm run test:integration:cli:android`) | `node:*` only. Fixtures are frida-test suites that are meant to break a bundle or a run (e.g. throw at load time, block the agent thread, kill the target) or to fail on purpose, so keep them out of `tests/integration/suites/`: frida-test collects `*.test.ts` recursively. |

## Key Commands

- **Build host code**: `npm run build` (`tsc -b`)
- **Clean build artifacts**: `npm run clean`
- **Run host unit tests**: `npm run test:unit`
- **Typecheck host unit tests** (`@swc/jest` does not typecheck): `npx tsc -p tests/unit/tsconfig.json`
- **Dry-run compile & typecheck `src/agent-runtime/` + integration suites (no device needed)**:
  `npm run build && node ./bin/frida-test-compile.js ./tests/integration/suites -o /tmp/frida-test-agent.js`
- **Run all Android integration tests** (suites, then CLI checks): `npm run test:integration:android`
- **Run only the agent suites**: `npm run test:integration:suites:android`
- **Run only the CLI checks**: `npm run test:integration:cli:android`
- **Run the agent suites in the iOS Simulator** (macOS, booted simulator with the target app of `tests/target-apps/ios/` installed): `npm run test:integration:suites:ios:simulator`. Suites must skip what needs Android (e.g. `Java.available ? describe : describe.skip`) and pick platform modules by `Process.platform`. CI: `.github/workflows/test-ios.yml`; it needs Frida >= 17.31.1, as earlier releases since 17.15.0 crash the Simulator's apps as they attach.

## Coding & Maintenance Conventions

- **Comments & Naming**: **Do not add JSDoc, docblocks, or header comments to functions, methods, classes, interfaces, fields, or tests by default.** Code tells *how*, comments tell *why*:
  - Convey *what* through clear variable/function names and small extracted helpers instead of comments. Keep names meaningful without being ridiculously long, and never make a variable name more verbose than its type name (e.g. `func: ScheduledFunc`, not `function: ScheduledFunc`).
  - Never duplicate what the code, type signature, or `it(...)` test title already says, and never use a comment to excuse unclear code—refactor or simplify the code instead (if a comment is hard to write clearly, the code itself needs restructuring).
  - Keep comments brief, accurate, and confusion-free. Write one only when the code cannot express *why*: unidiomatic workarounds, GumJS (V8/QuickJS) or Frida quirks, security invariants, non-obvious bug-fix edge cases, provenance/spec references for adapted algorithms or standards, or `TODO`/`FIXME` markers for incomplete work.
- **ESM & Imports**: `"type": "module"`, `"moduleResolution": "nodenext"`, and `"verbatimModuleSyntax": true` are enforced. Always include `.js` extensions on relative TypeScript imports (e.g., `import { logger } from "./logger.js";`) and use `import type` for type-only imports.
- **Public API Synchronization**: `package.json` exposes `./src/agent-runtime/globals.d.ts` as the package's `"types"` entrypoint. Any addition or signature change to globals, matchers, modifiers, hooks, or mocks must stay synchronized across `src/agent-runtime/globals.ts`, `src/agent-runtime/globals.d.ts`, the implementation modules, and the user docs (`README.md` and the topic pages in `docs/`, e.g. `docs/matchers.md`, `docs/mocking.md`, `docs/writing-tests.md`, `docs/cli.md`, `docs/reports.md`).
- **Untrusted test files**: A test file is code with the target's privileges, and must not be able to reach the host when the target is elsewhere (see `docs/security.md`). In `src/host/`: check every message and RPC result from the agent with the validators of `protocol.ts` before acting on it; pass text from the agent or the target through `escapeControlChars` (`sanitize.ts`) before printing it; run only frida-test's own frida-compile, with `process.execPath` and no shell; cache nothing; and never write into the project through a path that could be a symbolic link (create fresh paths with `mkdtemp` or the `wx` flag).
- **CI workflows** (`.github/`): no `pull_request_target`; `permissions: contents: read` at the top and more only on the job that needs it; `persist-credentials: false` on every checkout; values of the event (`${{ github.event.* }}`) go into `env:`, never into a `run:` script; a job that can publish or write installs no dependencies. Actions are referenced by version tag, not by commit SHA; Dependabot updates them.
- **Formatting**: Prettier (`.prettierrc`) uses 2-space indentation, double quotes, semicolons, trailing commas (`all`), LF line endings, and `printWidth: 150`.
- Commit messages (print only when asked; never run `git commit` yourself):
  - Subject line (`<= 72` chars, no trailing period): `<type>(<scope>): <imperative lowercase summary>` (or `<type>: <summary>` when repo-wide), with types `feat`, `fix`, `refactor`, `test`, `docs`, `ci`, `chore` and scopes `agent`, `host`, `android`, `ios`, `scripts`.
  - Blank line, then a ~72-column wrapped paragraph explaining *why* the change or fix is needed (root cause / motivation that stays out of code comments).
  - For multi-part changes, follow with `- <Imperative change>` bullets (wrapped at ~72 columns, no trailing period).
