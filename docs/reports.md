# Reports

[← Back to README](../README.md)

`frida-test` prints the results to the console with one of three [reporters](#reporters), and can also write them as a JSON report after the run (`-o`).

Text that comes from the agent (names, error messages and stacks, logged output) has its control characters (except tab and line feed), DEL, C1 controls and Unicode bidirectional overrides replaced by `\uXXXX` escapes, in the reports as in the console output (see [Security](./security.md#what-frida-test-protects)).

## Reporters

`--reporter` chooses what `frida-test` prints while the run happens. The exit code and the JSON report of `-o` are the same with each of them.

| Reporter   | Prints                                                                                                                            |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `pretty`   | The default: what the tests log as they log it, every suite with all of its tests, and a summary                                  |
| `failures` | Only what failed, and the summary (see [Only the Failures](#only-the-failures))                                                   |
| `ndjson`   | One JSON record per line on stdout, for tools, and the output of `pretty` on stderr (see [Streaming Results](#streaming-results)) |

The environment variable `FRIDA_TEST_REPORTER` sets the reporter when `--reporter` is not given, so that the scripts of a project can stay as they are:

```bash
FRIDA_TEST_REPORTER=failures npm test
```

`frida-test` never chooses a reporter by itself: output that goes into a pipe or a file is the same as in a terminal.

### Only the Failures

`--reporter failures` is for large suites, and for whoever only needs to know whether the run passed and what failed, such as a CI log or an AI agent that runs the tests. A run in which everything passes prints only the summary:

```text
Summary
  Suites:   6 passed, 6 total
  Tests:    12 passed, 12 total
  Duration: 264ms

 PASS  All tests passed
```

Each failure is printed when its suite is done, under its full name (the suite, the nested `describe` blocks and the test), with what `pretty` prints for it (the message, the diff and the stack) and what the test logged with `console.*`, including from its `beforeEach`/`afterEach` hooks:

```text
❌ Network › SSL › pins the certificate (3ms)
  Error: Expected "a" to be "b"
  - Expected
  + Received

  - "b"
  + "a"
      ...
      at <anonymous> (tests/network.test.ts:9:19)
  Output:
    hooking SSL_read
    [warning] no pin for example.org

Summary
  Suites:   5 passed, 1 failed, 6 total
  Tests:    11 passed, 1 failed, 12 total
  Duration: 271ms

 FAIL  1 test(s) failed
```

- Suites and tests that passed or were skipped are only counted, also those that `-g` skips.
- A `describe` that threw, or whose `beforeAll` hook threw, is printed once, with the number of its tests that failed with it. A failed `afterAll` hook is printed as `afterAll hook` of its `describe`, or of its file.
- The three dots stand for the frames of `frida-test` itself, which are left out above.
- When the run is aborted (a crash, a blocked agent, `-t`), the step that was running is printed as a failure, followed by what was not run and by `Run aborted` above the summary.
- What the agent logs is not printed as it happens. The lines a failed test logged are printed with it; the lines of tests that passed, and lines logged outside a test (in a `beforeAll`/`afterAll` hook or when a file loads), are not printed. Use `pretty` to see them.
- Warnings and errors of `frida-test` itself, such as a test file that does not compile or load, are printed to stderr as with `pretty`.

## JSON Report

`-o <path>` writes the run's summary as JSON: counts (`total`, `passed`, `failed`, `skipped`), `durationMs`, and a result tree per suite in `testSuitesResults` (each node with `name`, `status` of `passed`, `failed` or `skipped`, `durationMs`, and `error` and `children` where they apply). A failed node may also carry `failureReason`: `timeout`, `crashed`, or `incomplete` for a test that never ran because the run was aborted. A run that was cut short by a crash, a blocked agent or `-t` also has `aborted` (`{ reason, message }`) and `incomplete` (the number of tests that never ran, already included in `failed`; with `--isolate`, a file that never ran counts as one). If it was cut short after its last test, the failed suite `(run did not finish)` stands for it.

Some suites stand for no `describe()`: a test file without tests, `(registered too late)`, `(outside of a test)`, and `afterAll hook` for hooks at the top level (see [Writing Tests](./writing-tests.md#errors-in-callbacks)).

Each node may also carry:

- `location`: where the test or `describe()` was declared, as `{ file, line, column }`, with `file` relative to the current directory. It points at the call in the `*.test.ts` file, also when a test is declared through a helper in another file.
- `output`: on a test, what it logged with `console.*`, including from its `beforeEach`/`afterEach` hooks, as `{ level, text }` entries (`level` is `info` for `console.log`, `warning` for `console.warn` and `error` for `console.error`). At most 1000 lines per test are kept. Output is assigned to the test that was running when it arrived, so a line logged later by a callback (an `Interceptor` hook, a timer) belongs to whichever test is running then, or to none.
- `error.stack`: the error's stack, as the runtime formats it (QuickJS and V8 differ), with the paths of its frames relative to the current directory like `location.file`, so editors and CI can link both the same way. Frames whose path the source map gives without a directory are kept as they are. The console output prints the same frames.
- `error.message` and `error.stack` of a test that failed more than once: the first failure, with the later ones (a failed `afterEach`, errors in callbacks) after it in the stack.
- `error.matcher`, `error.expected`, `error.actual`: for a failed comparison, the matcher and the two values, formatted as in the printed diff (without the `undefined` properties the matcher ignores).

## Streaming Results

With `--reporter ndjson`, `frida-test` writes one JSON object per line to stdout while the run happens, for tools that follow a run live, such as an editor integration or a CI job that annotates failures. Everything it prints for people (results, summary, logs) goes to stderr instead. On the local device, where a spawned program would otherwise write into stdout, `--stdio` defaults to `pipe` with this reporter, and the program's output becomes `target-output` records.

Every record has a `type`:

| `type`          | When                                                                                                             | Fields                                                                                                                                              |
| --------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run-start`     | A run begins; again for every re-run in watch mode                                                               |                                                                                                                                                     |
| `plan`          | The agent starts its tests (with `--isolate`, once per file)                                                     | `suites`: `{ name, tests, skipped }` for each suite                                                                                                 |
| `suite-start`   | A suite begins                                                                                                   | `name`                                                                                                                                              |
| `test-start`    | A test begins                                                                                                    | `suite`, `path`, `location`                                                                                                                         |
| `output`        | The agent logged a line                                                                                          | `level`, `text`; and, if something was running, `suite`, `path`, `step` (`test`, `beforeEach`, `afterEach`, `beforeAll`, `afterAll`) and `location` |
| `target-output` | A spawned program wrote to stdout or stderr                                                                      | `pid`, `fd` (1 or 2), `text`                                                                                                                        |
| `test`          | A test's result                                                                                                  | `suite`, `path`, and the test's result fields (`name`, `status`, `durationMs`, and `failureReason`, `error`, `location`, `output` where they apply) |
| `suite`         | A suite finished                                                                                                 | `name`, `status`, and its result tree in `result`                                                                                                   |
| `run-end`       | The run is over, also when `-t` ended it                                                                         | `total`, `passed`, `failed`, `skipped`, `durationMs`, and `incomplete` and `aborted` for an aborted run                                             |
| `error`         | The run failed as a whole (the agent did not load, the target could not be attached) or was interrupted (Ctrl+C) | `message`                                                                                                                                           |

`path` holds the names from the suite's top-level `describe()` down to the test. Every test gets exactly one `test` record: those that ran when they finish, and the others (skipped, filtered out, or not run because their `describe()` failed) when their suite finishes. A `describe()` that failed before it had a test, and a failed `afterAll`, have a `test` record too. In an aborted run, one record per suite stands for all tests of it that didn't run.

```sh
frida-test -U -f org.owasp.mastestapp --reporter ndjson ./tests 2>/dev/null | jq -c 'select(.type == "test" and .status == "failed")'
```
