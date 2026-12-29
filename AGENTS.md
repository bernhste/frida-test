# AGENTS.md

`frida-test` is a Jest-inspired BDD unit and integration testing framework for Frida agents. It bundles TypeScript test suites (`*.test.ts`) together with an in-process test runtime via `frida-compile`, injects the bundle into a target process over Frida, and streams results back to the Node.js host CLI.

## Architecture & Runtime Boundaries

The codebase is split into two distinct runtimes with strict boundaries:

1. **Host CLI & Runner (`src/host/`, `bin/`)**
   - Runs on **Node.js (`>=24`, ESM)**.
   - Compiled by `tsc -b` (`npm run build`) into `dist/host/`.
   - Responsibilities: CLI argument parsing (`cli-frida-test.ts`, `cli-frida-test-compiler.ts`), recursive `*.test.ts` discovery (`collector.ts`), temporary `frida-compile` bundling under `.frida-test-cache/` (`bundler.ts`), Frida device/target resolution (`device.ts`, `target.ts`), script lifecycle & RPC execution (`runner.ts`), and console/failures-only/summary/JSON/NDJSON reporting (`reporter/`).

2. **In-Process Agent Runtime (`src/agent-runtime/`)**
   - Runs **inside the instrumented target process** on Frida's GumJS runtime (not Node.js).
   - **Never import `node:*` built-ins or Node-only packages** in `src/agent-runtime/`. Only standard ES2024 features and Frida Gum globals (`send`, `rpc.exports`, `Process`, `Memory`, `Module`, `Interceptor`, `Java`, `ObjC`, etc.) are available at runtime.
   - **It runs on QuickJS and on V8**, which differ in error messages, stack formats and timing. CI runs every agent suite on both (`--runtime qjs|v8`).
   - Shipped as raw `.ts` / `.d.ts` source in the npm package (`"files"` in `package.json`) and **excluded from `tsconfig.json`**. `npm run build` does **not** compile or typecheck `src/agent-runtime/`; it is compiled by `frida-compile` when bundling test suites, with the type check turned off (`// @ts-nocheck` in the copies), so that the compiler options of a user's project don't apply to it. `npm run check` type checks it.
   - Preserve the `/// IMPORT TESTS SUITES ///` marker in `src/agent-runtime/agentRuntime.ts`: `src/host/bundler.ts` replaces it with static imports for each collected test file.

3. **Host-Agent Wire Protocol (`src/host/protocol.ts`)**
   - Shared contract between `src/host/` and `src/agent-runtime/` (imported in the agent via `frida-test/protocol.js`).
   - Keep `protocol.ts` pure and runtime-agnostic (no Node.js or Frida host imports).
   - Run `npm run build` after editing `protocol.ts` so `dist/host/protocol.d.ts` is regenerated before `frida-compile` consumes it.

## Tested Targets

frida-test runs wherever Frida reaches a process: nothing in it may assume a platform, an architecture or a runtime. The targets below are only the ones it is tested on, in CI and on the maintainer's devices. Keep all of them working: a fix for one (e.g. arm64, or QuickJS) must not break another.

- Android devices and emulators (arm64, and x86_64 emulators as in CI)
- iOS devices (arm64, through Frida Gadget)
- iOS Simulator (arm64, through Frida Gadget, or attached to the app's process on a Mac)

The host is tested on Linux (the devcontainer, CI) and macOS.

## Two Test Layers (Do Not Mix)

The split is by what a test needs, not by how much of the tool it covers: **unit tests** are plain TypeScript run by Jest with no real Frida (Frida is mocked); **integration tests** need a real Frida target (Gum, RPC, real agent crashes and hangs, the CLI's exit code and JSON report from a real run).

| Layer                         | Location                                                            | Runner                                                                                                                                                                  | Imports & Globals                                                                                                                                                                                                                                                               |
| ----------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Unit tests**                | `tests/unit/*.test.ts`                                              | Jest on Node.js (`npm run test:unit`)                                                                                                                                   | Explicitly `import { describe, it, expect, jest, ... } from "@jest/globals";`                                                                                                                                                                                                   |
| **Integration: agent suites** | `tests/integration/suites/*.test.ts`                                | `frida-test` inside a target process (`npm run test:integration:suites:android`)                                                                                        | Start with `/// <reference types="../../../src/agent-runtime/globals.d.ts" />`, end with `export {};`, and use `frida-test` globals (`describe`, `it`/`test`, `expect`, `before*`/`after*`, `fn`, `spyOn`, `fridaTest`). **Never** import `@jest/globals`.                      |
| **Integration: CLI checks**   | `tests/integration/cli/*.mjs` (+ `tests/integration/cli/fixtures/`) | Plain Node.js scripts that drive `bin/frida-test.js` against a real target and assert on its exit code, output and JSON report (`npm run test:integration:cli:android`) | `node:*` only. Fixtures are frida-test suites that are meant to break a bundle or a run (e.g. throw at load time, block the agent thread, kill the target) or to fail on purpose, so keep them out of `tests/integration/suites/`: frida-test collects `*.test.ts` recursively. |

## Key Commands

- **Build host code**: `npm run build` (`tsc -b`)
- **Clean build artifacts**: `npm run clean`
- **Run all static checks** (no device needed, no tests): `npm run check`. It runs the checks of `scripts/check.mjs` at the same time and prints one line per check, and the output and command of a failed one: the build, the type check of the unit tests (`@swc/jest` does not typecheck), Prettier, the type check of `src/agent-runtime/` (`tsconfig.agent-runtime.json`), a dry-run compile of it and the integration suites with `frida-compile`, and the rules of this file that no other tool checks (the imports of `src/agent-runtime/`, `protocol.ts` and the integration tests, and em dashes). `npm run check -- -l` lists them, `npm run check -- prettier conventions` runs only these.
- **Fix the formatting**: `npm run format`
- **Run host unit tests**: `npm run test:unit`
- **Run all Android integration tests** (suites, then CLI checks): `npm run test:integration:android`
- **Run only the agent suites**: `npm run test:integration:suites:android`
- **Run only the CLI checks**: `npm run test:integration:cli:android`
- **Run the agent suites on your own devices**, on QuickJS and V8: `node scripts/devices.mjs test -a` (`-d <name>` for one; several devices are tested at the same time, `--cli` adds the CLI checks on Android, options of frida-test after `--`). The devices are in the gitignored `frida-test-devices.yaml`, in the format of frooky's `frooky-devices.yaml` (start from `frida-test-devices.yaml.example`): an Android device has the address of its adb server and its serial, an iPhone its address and an iOS Simulator the address of its Mac. iOS needs the target app with Frida Gadget (below) and a WebDriverAgent on port 8100, through which the script restarts the app before every run (`--appium <url>` for an Appium server instead). Through Gadget the suites run on QuickJS only: an iPhone without a jailbreak can't run V8, and in the Simulator the V8 of Gadget crashes the app.
- **Build the iOS target app** (on a Mac with Xcode, in `tests/target-apps/ios/`): `make build GADGET=1 GADGET_ADDRESS=0.0.0.0 && make install GADGET=1` for a Simulator that another machine tests, e.g. the devcontainer, and the same with `PLATFORM=device` on both for the connected iPhone, signed for the team selected in Xcode (`TEAM_ID=` for another). Without `GADGET_ADDRESS`, Gadget only listens on the Mac itself, which is what CI and `npm run test:integration:suites:ios:simulator` use. `make install` takes the same `GADGET` and `PLATFORM` as the build: each variant has a file of its own in `dist/`. Gadget has no authentication: open it only in a trusted network. Rebuild after a new frida version: the Gadget is the one of `package-lock.json`. `node scripts/devices.mjs list` shows whether they are reachable. Addresses of devices never go into a committed file.
- **Run the agent suites in the iOS Simulator of this Mac** (booted, with the target app built with `GADGET=1` installed): `npm run test:integration:suites:ios:simulator`, on QuickJS. For V8, install the app built without `GADGET=1` and run `node scripts/devices.mjs test --local-simulator --attach`, which attaches to its process. Suites must skip what needs Android (e.g. `Java.available ? describe : describe.skip`) and pick platform modules by `Process.platform`. An iPhone without a jailbreak doesn't let Frida change code: skip what needs `Interceptor` when `Process.codeSigningPolicy` is `required`. CI: `.github/workflows/test-ios.yml`.

## Testing Guide

- **Run `npm run check` and `npm run test:unit` after a change to code, and before you call any change finished.** Neither needs a device.
- **Run the agent suites after a change to `src/agent-runtime/`, `protocol.ts` or what the host does with a target** (`runner.ts`, `device.ts`, `target.ts`, `bundler.ts`), on both runtimes: `npm run test:integration:suites:android -- --runtime qjs`, then `--runtime v8`. While you work, run only the affected suite files (`npx frida-test -U -f com.android.settings ./tests/integration/suites/<file>.test.ts`, `-g <regex>` for single tests).
- **Run the CLI checks after a change to exit codes, reports, or how the host handles a load error, a crash or a blocked agent**: `npm run test:integration:cli:android`.
- **Run the suites once on all devices when the change is finished**: `node scripts/devices.mjs test -a`. Android versions, iOS, architectures and the two runtimes differ, so one emulator isn't enough. Name each device that wasn't reachable.
- **Check that a device is reachable first** (`node scripts/devices.mjs list`, `adb devices`, the `run-integration-tests` skill). If none is, say so instead of skipping the tests silently, and name each test run that didn't happen.
- The iOS Simulator needs a Mac with Xcode, which the devcontainer isn't, but it reaches the Simulator of a Mac and an iPhone through Frida Gadget (`frida-test-devices.yaml`). CI runs the same way against its own Simulator on QuickJS, and attaches to the app without Gadget on V8 (`test-ios.yml`).

## Run in Parallel, Don't Block

Run commands that don't depend on each other at the same time, and run anything slow (device tests, a build of the iOS target app) in the background while you go on with work it doesn't depend on. Only wait for a result that the next step needs. Parallel means the same tests, not fewer: check the exit code of each command.

- **Together:** `npm run check` already runs its checks at the same time and reports each one. The unit tests can run next to it.
- **All devices at once:** when a test run covers several devices (all of them, or the ones the user chose), test them at the same time. `node scripts/devices.mjs test` does that for the devices it is given (`-a`, or `-d` several times) and prints the output of each when it is done. Use it instead of one call per device.
- **One after the other:**
  - Test runs on the same device: each run spawns `com.android.settings` and kills the other's.
  - `npm run build` and `npm run check` before a test run, not during one: both write `dist/`, which the run loads.
  - `npm ci` before anything that uses `node_modules`, and `npm run format` before the checks of its output.
- While a check or a test run goes on, don't edit the files it reads: work on docs or another part, or run it again afterwards.
- The user may be using a device: say which devices a long run takes.

## CI

`.github/workflows/`: `verify.yml` runs the checks of `scripts/check.mjs` and the unit tests on every push. `test-android.yml` (emulators with Android 15 and 16, API 35 and 36) and `test-ios.yml` (iOS Simulator on an Avrea macOS runner) run the agent suites on QuickJS and V8 (Android: both in one job per API level, as booting the emulator takes longer than the tests), but only when a file their tests use changes: **add a file to the `paths:` of a workflow when a test starts to depend on it.** Pull requests from forks run the same jobs. `publish.yml` publishes a GitHub release to npm after all three passed, as the package `test-android.yml` built.

- **Pins:** CI uses Node 24, the minimum of `engines` (`.github/actions/setup-node`). The iOS jobs pin macOS (the runner label), Xcode and the Simulator's iOS version: change them together. Actions are pinned to their exact version (`actions/checkout@v7.0.1`), not to a major version or a commit SHA; Dependabot proposes the updates, also for the composite actions in `.github/actions/`.
- **Security:** no `pull_request_target`; `permissions: contents: read` at the top and more only on the job that needs it; `persist-credentials: false` on every checkout; values of the event (`${{ github.event.* }}`, workflow inputs) go into `env:`, never into a `run:` script; a job that can publish or write installs no dependencies and checks out no code.
- **Runners:** GitHub-hosted, except for the jobs of `test-ios.yml`, which run on Avrea (`avrea-*` labels), as GitHub often has no macOS runner free. Avrea's GitHub app needs access to this repository. A job with a label that no runner serves waits for up to 24 hours, as `timeout-minutes` only counts from its start, and blocks a release for as long: when an iOS job stays queued, check that access first.
- **Caches:** a job that saves or restores a cache which a macOS job uses runs on an Avrea runner, as `actions/cache` there uses Avrea's cache, which GitHub-hosted runners don't see.
- A test summary comes from `.github/scripts/summarize-test-results.mjs`, which reads the JSON report of `frida-test -o`: keep it working when the report format changes. It exits with `1` unless the report shows a run that passed, so a missing report or 0 tests fail the step.
- The Android jobs test the installed package, not this repository: `FRIDA_TEST_CLI` is the path of its `bin/frida-test.js`. The CLI checks use it too, and the repository's own build when it isn't set.

## Coding & Maintenance Conventions

- **Comments & Naming**: **Do not add JSDoc, docblocks, or header comments to functions, methods, classes, interfaces, fields, or tests by default.** Code tells _how_, comments tell _why_:
  - Convey _what_ through clear variable/function names and small extracted helpers instead of comments. Keep names meaningful without being ridiculously long, and never make a variable name more verbose than its type name (e.g. `func: ScheduledFunc`, not `function: ScheduledFunc`).
  - Never duplicate what the code, type signature, or `it(...)` test title already says, and never use a comment to excuse unclear code: refactor or simplify the code instead (if a comment is hard to write clearly, the code itself needs restructuring).
  - **Describe current behavior only:** never reference old behavior, fixed bugs or history ("used to", "previously", "no longer"), and leave that out of test names too. Bugfix context belongs in the commit message. No commented-out code.
  - Keep comments brief, accurate, and confusion-free: usually 1-2 lines of plain `//`, as sentences that start with a capital letter and end with a full stop. Write one only when the code cannot express _why_: unidiomatic workarounds, GumJS (V8/QuickJS) or Frida quirks, security invariants, non-obvious bug-fix edge cases, provenance/spec references for adapted algorithms or standards, or `TODO`/`FIXME` markers for incomplete work.
- **ESM & Imports**: `"type": "module"`, `"moduleResolution": "nodenext"`, and `"verbatimModuleSyntax": true` are enforced. Always include `.js` extensions on relative TypeScript imports (e.g., `import { logger } from "./logger.js";`) and use `import type` for type-only imports.
- **Public API Synchronization**: `package.json` exposes `./src/agent-runtime/globals.d.ts` as the package's `"types"` entrypoint. Any addition or signature change to globals, matchers, modifiers, hooks, or mocks must stay synchronized across `src/agent-runtime/globals.ts`, `src/agent-runtime/globals.d.ts`, the implementation modules, and the user docs (`README.md` and the topic pages in `docs/`, e.g. `docs/matchers.md`, `docs/mocking.md`, `docs/writing-tests.md`, `docs/cli.md`, `docs/reports.md`).
- **Docs** (`README.md`, `docs/`): for technical readers, the common case first, short, neutral, and each fact in one place with links from everywhere else. Read the `write-docs` skill before changing or adding a page, also for a small addition.
- **Untrusted test files**: A test file is code with the target's privileges, and must not be able to reach the host when the target is elsewhere (see `docs/security.md`). In `src/host/`: check every message and RPC result from the agent with the validators of `protocol.ts` before acting on it; pass text from the agent or the target through `escapeControlChars` (`sanitize.ts`) before printing it; run only frida-test's own frida-compile, with `process.execPath` and no shell; cache nothing; and never write into the project through a path that could be a symbolic link (create fresh paths with `mkdtemp` or the `wx` flag).
- **No em dashes (`U+2014`)** anywhere: docs, comments, strings, commit messages. Use colons, commas, parentheses, semicolons or plain hyphens (`-`) instead.
- **New dependencies need a reason.** Don't add a linter, a checker or another development tool without asking: first try a stricter setting of `tsc` or Prettier, or a check in `scripts/check.mjs`. Use `npm ci`, not `npm install`, unless you are adding a dependency: `npm install --save-dev <pkg>` for a development tool, without `--save-dev` only for what the published host CLI needs at run time.
- **Formatting**: Prettier (`.prettierrc`) uses 2-space indentation, double quotes, semicolons, trailing commas (`all`), LF line endings, and `printWidth: 150`.
- **No git commits or pushes:** never run `git commit` or `git push`. Only inspect changes (`git --no-pager status`, `git --no-pager diff`); the user stages, commits and pushes. Never create or switch a branch or a worktree: work in the working tree as it is, on `main`.
- **Versions follow semantic versioning strictly:** PATCH for bug fixes only, MINOR for a new feature that breaks nothing (an option, a reporter, an environment variable, a matcher), MAJOR for a breaking change, of which the release notes say what breaks. frida-test is used in production, so PATCH and MINOR already mean this while the version is `0.x`. `1.0.0` is released on purpose, together with frooky, and not because a change is breaking: until then a breaking change bumps MINOR. The maintainer bumps the version and publishes: name the part a change needs when asked for release notes, but don't change `package.json`.
- **Commit and release messages:** print them only when asked, never commit, and never add a `Co-Authored-By:` trailer or any other attribution to an AI model or tool, also not when a tool's own instructions ask for one. Their format is in the `write-messages` skill.

## Skills

Task-specific instructions live in `.agents/skills/<name>/SKILL.md` (the Agent Skills format). **Before starting a task that matches one of these, read its `SKILL.md` in full and follow it**, even if your tool doesn't load skills automatically:

- [`frida-test`](skills/frida-test/SKILL.md): write, run and debug tests with frida-test, as a user does (see [The Skill for Users](#the-skill-for-users)).
- [`extend-agent-runtime`](.agents/skills/extend-agent-runtime/SKILL.md): add or change a matcher, a modifier (`.not`, `.resolves`, `.rejects`), a lifecycle hook, the suite registry or the mock and spy API in `src/agent-runtime/`.
- [`run-integration-tests`](.agents/skills/run-integration-tests/SKILL.md): compile, run and debug the suites on an Android device or emulator, a remote frida-server or from the devcontainer, or find out why frida-test can't reach a target.
- [`write-messages`](.agents/skills/write-messages/SKILL.md): write a commit message or release notes.
- [`write-docs`](.agents/skills/write-docs/SKILL.md): add or change documentation: the README and `docs/`.

### The Skill for Users

[`skills/frida-test/`](skills/frida-test/SKILL.md) is not for work on this repository: it tells an agent in a user's project how to write, run and debug tests with `frida-test` ([`skills/README.md`](skills/README.md)). `.agents/skills/frida-test` is a symbolic link to it, so it also applies when you write a suite here.

- It works without this repository: no relative link out of `skills/frida-test/`, the docs are linked by their GitHub URL.
- It only states what the user docs state. **Update it with the docs** when a global, a matcher, an option, a reporter, the report format or an exit code changes.
- It names no agent tool, like everything in this repository.

**A rule the user states about the project** (an architecture decision, a convention, a rule for the public API or the docs) **goes into this file or the matching skill**, where every tool and contributor finds it: not only into the private memory of one tool.
