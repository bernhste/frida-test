# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.5.0] - Unreleased

### Changed

- **Behavior change:** `frida-test` now exits with code `1` when one or more tests fail. Previously
  it only exited non-zero for a run failure (bad arguments, the target couldn't be attached, the
  script was destroyed unexpectedly, or the `-t` timeout), and exited `0` even when tests failed.
  CI jobs that relied on the exit code to gate on test results were silently passing on red runs;
  they will now correctly fail. See the [Exit codes](README.md#exit-codes) section of the README.
