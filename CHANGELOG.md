# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.5.0] - Unreleased

### Added

- `describe.skip()` / `it.skip()` (alias `test.skip()`) and `describe.only()` / `it.only()` (alias `test.only()`), reported via a new `skipped` test/suite status. Note that `.only` is evaluated across the whole bundled agent, not per file.
- A default 5 second timeout for every test and hook (`beforeEach`/`afterEach`/`beforeAll`/`afterAll`), overridable per test via a third argument to `it()`/`test()`. Previously a hung test or hook blocked the run until the global `-t`/`--timeout` was hit.
- `RunSummary.skipped` (and the `Suites`/`Tests` summary lines) now report a skipped count alongside passed/failed.
- New matchers: `toBeNaN()`, `toBeGreaterThanOrEqual()`, `toBeLessThanOrEqual()`, `toBeCloseTo()`, `toBeInstanceOf()`, `toHaveLength()`, `toHaveProperty()`, `toMatchObject()`.
- A content-addressed agent bundle cache under `.frida-test-cache/bundles/`: `frida-compile` (plus typechecking) is skipped when the agent runtime, `tsconfig.json`, and every collected `*.test.ts` file's content are unchanged since the last run. Add `--no-cache` to both `frida-test` and `frida-test-compile` to force a recompile; `-k`/`--keep` now also forces one, since a cache hit skips creating a workdir to keep.
- `-w`/`--watch` for `frida-test`: re-runs on changes to `<dir...>` by reloading a fresh bundle into the already-spawned/attached target, instead of re-spawning or re-attaching.

### Changed

- Failed tests now always include the error stack in their reported `TestError`, instead of only when `-v`/`--verbose` was passed. `-v` still controls the CLI's own lifecycle/progress logging.

- **Behavior change:** `frida-test` now exits with code `1` when one or more tests fail. Previously
  it only exited non-zero for a run failure (bad arguments, the target couldn't be attached, the
  script was destroyed unexpectedly, or the `-t` timeout), and exited `0` even when tests failed.
  CI jobs that relied on the exit code to gate on test results were silently passing on red runs;
  they will now correctly fail. See the [Exit codes](README.md#exit-codes) section of the README.
