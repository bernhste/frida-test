# Running Tests

[← Back to README](../README.md)

`frida-test` takes one or more paths, each a directory or a `*.test.ts` file, collects every `*.test.ts` file below the directories (except in `node_modules` and `.git`), compiles them together with the framework agent, and runs the resulting agent on the target.

```sh
frida-test [options] <path...>
```

The device, target and session options are those of Frida's own CLI with the test directories. Like `frida`, `frida-test` uses the local device unless told otherwise, and reads these environment variables:

| Environment variable                               | Description                                                                                                                                                          |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FRIDA_DEVICE`                                     | The device ID to use when none of `-D`, `-U`, `-R` and `-H` is given                                                                                                 |
| `FRIDA_HOST`                                       | The remote frida-server to use when none of `-D`, `-U`, `-R` and `-H` is given and `FRIDA_DEVICE` is not set                                                         |
| `FRIDA_CERTIFICATE`, `FRIDA_ORIGIN`, `FRIDA_TOKEN` | Defaults for `--certificate`, `--origin` and `--token`                                                                                                               |
| `FRIDA_DEVICE_OPTIONS`                             | Device options, as with `--device-option`, separated by spaces (shell quoting applies)                                                                               |
| `FRIDA_TEST_REPORTER`                              | The reporter (`pretty`, `ndjson` or `failures`) to use when `--reporter` is not given                                                                                |
| `FRIDA_TEST_TIMEOUT_FACTOR`                        | The factor to multiply the timeouts of tests and hooks by when `--timeout-factor` is not given                                                                       |
| `FRIDA_TEST_WATCHDOG_GRACE_MS`                     | How long past a step's timeout the agent may stay silent before it counts as blocked, in milliseconds (default: `5000`; see [Timeouts](./writing-tests.md#timeouts)) |

Like `frida`, `-D` and `-f` take one value: given twice, the last one counts. Remote options (`--certificate`, `--origin`, `--token`, `--keepalive-interval`) only apply with `-R` or `-H`.

## Options

| Option                                 | Description                                                                                                                                                                                                                                                        |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `-D, --device <id>`                    | Connect to device with the given ID                                                                                                                                                                                                                                |
| `-U, --usb`                            | Connect to USB device                                                                                                                                                                                                                                              |
| `-R, --remote`                         | Connect to remote frida-server                                                                                                                                                                                                                                     |
| `-H, --host <host>`                    | Connect to remote frida-server on HOST                                                                                                                                                                                                                             |
| `--certificate <cert>`                 | Speak TLS with HOST, expecting CERTIFICATE                                                                                                                                                                                                                         |
| `--origin <origin>`                    | Connect to remote server with "Origin" header set to ORIGIN                                                                                                                                                                                                        |
| `--token <token>`                      | Authenticate with HOST using TOKEN. Prefer `FRIDA_TOKEN`, which other users can't see in the process list, and `--certificate`: without it the token is sent unencrypted (see [Security](./security.md#remote-devices))                                            |
| `--keepalive-interval <interval>`      | Set keepalive interval in seconds, or 0 to disable (defaults to -1)                                                                                                                                                                                                |
| `--device-option <option>`             | Override a backend-specific option, such as `control-endpoint=(string)localabstract:/my-frida-server` (types: `string`, `bool`, `int`)                                                                                                                             |
| `-f, --spawn <target>`                 | Spawn the app or program. `--file`, its name in `frida`, works too                                                                                                                                                                                                 |
| `-F, --attach-frontmost`               | Attach to frontmost application                                                                                                                                                                                                                                    |
| `-n, --attach-name <name>`             | Attach to NAME                                                                                                                                                                                                                                                     |
| `-N, --attach-identifier <id>`         | Attach to IDENTIFIER                                                                                                                                                                                                                                               |
| `-p, --attach-pid <pid>`               | Attach to PID                                                                                                                                                                                                                                                      |
| `--stdio <inherit\|pipe>`              | Stdio behavior when spawning (defaults to `inherit`); with `pipe`, the program's output is printed by `frida-test`, with control characters escaped                                                                                                                |
| `--env <KEY=VALUE>`                    | Set an environment variable when spawning (may be used multiple times)                                                                                                                                                                                             |
| `--aux <option>`                       | Set aux option when spawning, such as `uid=(int)42` (types: `string`, `bool`, `int`)                                                                                                                                                                               |
| `--realm <native\|emulated>`           | Realm to attach in                                                                                                                                                                                                                                                 |
| `--exceptor <full\|handler-only\|off>` | Configure the exception handling mode                                                                                                                                                                                                                              |
| `--disable-unwind-broker`              | Disable the unwind broker                                                                                                                                                                                                                                          |
| `--disable-exit-monitor`               | Disable the exit monitor. Messages a test sends right before the target exits can then get lost                                                                                                                                                                    |
| `--disable-thread-suspend-monitor`     | Disable the thread suspend monitor                                                                                                                                                                                                                                 |
| `--linker-notifier-offset <offset>`    | Add a linker notifier OFFSET, decimal or `0x` hex (may be specified multiple times)                                                                                                                                                                                |
| `-o, --output <path>`                  | Path of the output file for the JSON report (default: disabled; see [JSON Report](./reports.md#json-report)). A missing folder is created, and the report of an earlier run is removed when a run starts. A symbolic link that leads out of the project is refused |
| `-g, --grep <regex>`                   | Run only the tests whose full name matches REGEX, case-insensitively; the others are reported as skipped (see [Filtering Tests by Name](./writing-tests.md#filtering-tests-by-name))                                                                               |
| `--reporter <name>`                    | `pretty` (default), `failures` (only what failed and the summary) or `ndjson` (JSON records on stdout); `FRIDA_TEST_REPORTER` sets it too (see [Reporters](./reports.md#reporters))                                                                                |
| `-t, --timeout <s>`                    | Abort the run after this many seconds and report what ran until then (default: `600`, `0` disables, at most `2147483`). The start, from the device to the loaded test files, has a limit of its own: the same, but at least 60 seconds                             |
| `--timeout-factor <number>`            | Multiply the timeouts of all tests and hooks by this number, greater than 0, e.g. `4` or `1.5` (default: `1`); `FRIDA_TEST_TIMEOUT_FACTOR` sets it too (see [Timeouts](./writing-tests.md#timeouts))                                                               |
| `-d, --delay <s>`                      | Start running the test suites after this many seconds, e.g. `0.5` (default: `0`, at most `2147483`). A last resort: prefer a `beforeAll` that waits for what the tests need (a class, a module), or `--pause` when they must hook before the app runs              |
| `--runtime <qjs\|v8>`                  | Script runtime to run the tests in (default: Frida's default, QuickJS)                                                                                                                                                                                             |
| `--isolate`                            | Run each test file in a freshly spawned target, killed afterwards (requires `-f`; see [Isolating Test Files](#isolating-test-files))                                                                                                                               |
| `--pause`                              | Leave the spawned target paused until a test calls [`fridaTest.resume()`](./mocking.md#resuming-a-paused-target); resumed after the run if no test did (requires `-f`)                                                                                             |
| `--kill-on-exit`                       | Kill the spawned target when the run is over                                                                                                                                                                                                                       |
| `-k, --keep-bundle`                    | Keep the generated agent bundle in `.frida-test-cache/`                                                                                                                                                                                                            |
| `--allow-imports-from <dir>`           | Allow test files to import files from this folder outside the project (may be used multiple times; see [Agent Bundling](#agent-bundling))                                                                                                                          |
| `-w, --watch`                          | Re-run on changes to `<path...>`, reusing the spawned/attached target (see [Watch Mode](#watch-mode))                                                                                                                                                              |
| `-v, --verbose`                        | Enable verbose logging                                                                                                                                                                                                                                             |
| `-h, --help`                           | Shows the help message                                                                                                                                                                                                                                             |
| `--version`                            | Shows the version of `frida-test`                                                                                                                                                                                                                                  |

## Watch Mode

With `-w`/`--watch`, after the first run `frida-test` keeps the target process attached and watches `<path...>` for changes. On a change it re-collects the test suites (so added/removed files are picked up), rebundles, and reloads the bundle into the _same_ attached process - no re-spawn, no re-attach, no `-d` delay - before re-running and printing a fresh summary. Changes that arrive while a run is already in progress are coalesced into a single follow-up run rather than queued one-by-one. If a suite throws while the bundle loads (for example by touching `ObjC.classes` at the top level on Android), the error and its stack are printed and watching continues, including when this happens on the first run; the next save re-runs. Test files that don't compile are reported in the same way. Changes in `.frida-test-cache`, `node_modules` and `.git`, and of the report of `-o`, don't count. Press Ctrl+C to stop.

If a run [crashes](./writing-tests.md#crashes) the target or [blocks the agent's thread](./writing-tests.md#timeouts), the target can't run another agent, so watch mode stops with an error; restart `frida-test` to continue. `--watch` can't be combined with `--isolate`.

## Isolating Test Files

By default every test file runs in one agent inside one target process, so state left behind by one file (hooks, patched memory, app state) is visible to the next, and a file that throws while loading, crashes the target, or blocks the agent's thread stops all of them. With `--isolate`, `frida-test` bundles each test file on its own and runs it in a target spawned for it (`-f`), which it kills once the file has run. A file that fails to load is reported as a failed suite named after the file, and the other files still run. The summary, JSON report and exit code cover all files together. Spawning a process per file makes the run slower.

## Choosing the JavaScript Runtime

`--runtime qjs` or `--runtime v8` loads the agent into that GumJS runtime, to test code whose behaviour differs between them (performance, `Error.stack` format, language features). Without it, Frida picks its default runtime (QuickJS).

## Agent Bundling

Every run (and, in watch mode, every re-run) compiles the test files afresh with the frida-compile that `frida-test` depends on: nothing is cached, so the agent is always built from the test files as they are now. Compiling happens in a new temporary directory under `.frida-test-cache/` in your project, which is removed once the bundle is built; `-k`/`--keep-bundle` keeps it for inspection. `frida-test` refuses to work in a `.frida-test-cache` that is a symbolic link. The `.frida-test-cache/bundles/` directory of older versions is removed. See [Security](./security.md) for why.

Test files can import files of the project, of the workspace it belongs to (the nearest folder above with `workspaces` in its `package.json` or a `pnpm-workspace.yaml`, inside the same git repository), and of the `node_modules` folders that Node.js searches. Any other file stops the run with a list of the files, as it would be copied to the target. This includes packages behind a link that leads out of the project (`npm link`) and test files outside of it. `--allow-imports-from <dir>` allows a folder.

The compiler options of your `tsconfig.json` apply to your files. Files that a test file imports only to run them (`import "./setup.js"`) also run when the `package.json` has `"sideEffects": false`.

## Exit codes

| Code         | Meaning                                                                                                                                                                                                                                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `0`          | Every test passed or was skipped, also when `-g` matches no test                                                                                                                                                                                                                                                         |
| `1`          | At least one test failed (including a test that timed out, crashed the target or never ran because the run was aborted), a test file has no test, the run was aborted (a crash, a blocked agent, the `-t` timeout), or the run itself failed (bad arguments, no `*.test.ts` file found, the target couldn't be attached) |
| `130`, `143` | The run was interrupted by Ctrl+C or `SIGTERM` (see [Stopping a Run](#stopping-a-run))                                                                                                                                                                                                                                   |

`frida-test` uses the same exit code for both a failing run and a failed run, so a CI job only needs to check whether the command exited non-zero.

## Stopping a Run

Ctrl+C or `SIGTERM` ends a run with exit code `130` or `143`, after `frida-test` has unloaded the agent and removed its temporary directory. The target is killed with `--kill-on-exit` or `--isolate`, or if `frida-test` spawned it and its agent can't be unloaded; otherwise it goes on, also if it was still paused. An interrupted run writes no JSON report. A second Ctrl+C ends `frida-test` at once, without cleaning up.

In [watch mode](#watch-mode), Ctrl+C is the normal way to stop: after the first run, it waits for a run that is going on, and the exit code is that of the last run.

## `frida-test` Examples

```sh
# Spawn an Android app on a USB device, tests in ./tests/android and ./tests/shared
frida-test -U -f org.owasp.mastestapp ./tests/android ./tests/shared

# Run one test file
frida-test -U -f org.owasp.mastestapp ./tests/android/classloader.test.ts

# Attach to a running process by PID on a USB device
frida-test -U -p 4926 ./tests/android

# Attach to a running iOS app by identifier
frida-test -U -N org.owasp.mastestapp.MASTestApp-iOS ./tests/ios ./tests/shared

# Run each test file in its own freshly spawned app, in the V8 runtime
frida-test -U -f org.owasp.mastestapp --isolate --runtime v8 ./tests/android

# Hook before the app runs: the app stays paused until a test calls fridaTest.resume()
frida-test -U -f org.owasp.mastestapp --pause ./tests/startup

# On a slow CI machine: give every test and hook four times its timeout
FRIDA_TEST_TIMEOUT_FACTOR=4 frida-test -U -f org.owasp.mastestapp ./tests

# Choose the device through the environment, as with frida
FRIDA_DEVICE=emulator-5554 frida-test -f org.owasp.mastestapp ./tests/android

# Connect to a remote frida-server on HOST with authentication
frida-test -H 192.168.1.10:27042 --token secret -p 4926 ./tests/shared
```

## Compiling the Agent

`frida-test` automatically bundles the test suites and compiles them together with the testing framework into a Frida agent.

If you only want to compile this agent, use `frida-test-compile`:

```sh
frida-test-compile [options] <path...>
```

| Option                       | Description                                                                                        |
| ---------------------------- | -------------------------------------------------------------------------------------------------- |
| `-o, --output <path>`        | Path of the output file for the compiled agent (default: stdout)                                   |
| `-k, --keep-bundle`          | Keep the generated agent bundle in `.frida-test-cache/`                                            |
| `--allow-imports-from <dir>` | Allow test files to import files from this folder outside the project (may be used multiple times) |
| `-h, --help`                 | Shows the help message                                                                             |
| `--version`                  | Shows the version of `frida-test`                                                                  |

### `frida-test-compile` Examples

```sh
# Collects all tests in ./tests, compiles the frida-test agent, and prints it to stdout
frida-test-compile ./tests

# Collects all tests in ./tests, compiles the frida-test agent, and stores it in ./frida-test-agent.js
frida-test-compile ./tests -o ./frida-test-agent.js
```
