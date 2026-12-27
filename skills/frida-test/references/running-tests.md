# Running Tests

Full page: [Running Tests](https://github.com/bernhste/frida-test/blob/main/docs/cli.md). `npx frida-test --help` prints all options.

```sh
frida-test [options] <path...>
```

A path is a directory, of which every `*.test.ts` file is collected, also in subdirectories, or one `*.test.ts` file.

## Device and Target

The options are those of Frida's own CLI. Without a device option, the local device is used.

| Option                        | Meaning                                         |
| ----------------------------- | ----------------------------------------------- |
| `-U`                          | The USB device                                  |
| `-D <id>`                     | The device with this ID                         |
| `-H <host>`, `-R`             | A remote frida-server                           |
| `-f <target>`                 | Spawn the app or program                        |
| `-N <identifier>`             | Attach to the running app                       |
| `-n <name>`, `-p <pid>`, `-F` | Attach by name, by PID, or to the frontmost app |

`FRIDA_DEVICE` and `FRIDA_HOST` choose the device when no option does. Pass a token of a remote frida-server as `FRIDA_TOKEN`, not as `--token`.

```sh
# Spawn an Android app on a USB device
frida-test -U -f org.owasp.mastestapp ./tests

# Attach to a running iOS app by identifier
frida-test -U -N org.owasp.mastestapp.MASTestApp-iOS ./tests

# Choose the device through the environment
FRIDA_DEVICE=emulator-5554 frida-test -f org.owasp.mastestapp ./tests/android
```

## Options for a Test Run

| Option                | Use                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------- |
| `-g <regex>`          | Run only the tests whose full name matches, the others are reported as skipped                          |
| `--reporter failures` | Print only what failed and the summary. Also `FRIDA_TEST_REPORTER=failures`                             |
| `-o <path>`           | Write the JSON report                                                                                   |
| `--isolate`           | Run each test file in a freshly spawned target, killed afterwards (needs `-f`)                          |
| `--pause`             | Keep the spawned target paused until a test calls `fridaTest.resume()` (needs `-f`)                     |
| `--runtime <qjs\|v8>` | The JavaScript runtime of the agent (default: QuickJS)                                                  |
| `-d <s>`              | Wait this many seconds (e.g. `0.5`) before the tests start. A last resort: prefer a wait in `beforeAll` |
| `-t <s>`              | Abort the run after this many seconds and report what ran (default: `600`)                              |
| `--timeout-factor 4`  | Multiply the timeouts of all tests and hooks on a slow machine. Also `FRIDA_TEST_TIMEOUT_FACTOR=4`      |
| `--kill-on-exit`      | Kill the spawned target when the run is over                                                            |
| `-w`                  | Watch mode: re-run on changes in the same process. Runs until stopped, so not for a run you wait for    |
| `-k`                  | Keep the compiled agent in `.frida-test-cache/` to inspect it                                           |

## Isolating Test Files

By default all files run in one agent in one process: a file that throws while it loads, crashes the target or blocks the agent's thread stops all of them. With `--isolate`, each file is bundled on its own and runs in a target spawned for it. Use it when files change state that others see, or to find out which file breaks a run. It is slower, and can't be combined with `--watch`.

## The Run Does Not Start

- **The device or target is not found:** check with Frida's own tools (`frida-ls-devices`, `frida-ps -U -ai`) that the device is there and that the identifier is right.
- **A test file does not compile or load:** the error is printed to stderr and the exit code is `1`. With `--isolate` it is a failed suite named after the file, and the other files still run.
- **No `*.test.ts` file below the given directories:** the run fails with exit code `1`.
- **`No test ran`, exit code `0`:** every test was skipped, e.g. because `-g` matches nothing.
- **`The tests import files from outside the project`:** they would be copied to the target. Move them into the project (the folder with `frida-test` in its `node_modules`), or install them as a package.
- Add `-v` for verbose logging.

## Compiling Only

`frida-test-compile <path...> -o agent.js` writes the agent without running it. `fridaTest.resume()` never resolves in an agent that another host loads.
