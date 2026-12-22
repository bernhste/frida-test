# Reports

[← Back to README](../README.md)

Besides the console output, `frida-test` can write the results as a JSON report after the run (`-o`) or stream them as NDJSON while the run happens (`--reporter ndjson`).

Text that comes from the agent (names, error messages and stacks, logged output) has its control characters (except tab and line feed), DEL, C1 controls and Unicode bidirectional overrides replaced by `\uXXXX` escapes, in the reports as in the console output (see [Security](./security.md#what-frida-test-protects)).

## JSON Report

`-o <path>` writes the run's summary as JSON: counts (`total`, `passed`, `failed`, `skipped`), `durationMs`, and a result tree per suite in `testSuitesResults` (each node with `name`, `status` of `passed`, `failed` or `skipped`, `durationMs`, and `error` and `children` where they apply). A failed node may also carry `failureReason`: `timeout`, `crashed`, or `incomplete` for a test that never ran because the run was aborted. A run that was cut short by a crash or a blocked agent also has `aborted` (`{ reason, message }`) and `incomplete` (the number of tests that never ran, already included in `failed`).

Each node may also carry:

- `location`: where the test or `describe()` was declared, as `{ file, line, column }`, with `file` relative to the current directory. It points at the call in the `*.test.ts` file, also when a test is declared through a helper in another file.
- `output`: on a test, what it logged with `console.*`, including from its `beforeEach`/`afterEach` hooks, as `{ level, text }` entries (`level` is `info` for `console.log`, `warning` for `console.warn` and `error` for `console.error`). At most 1000 lines per test are kept. Output is assigned to the test that was running when it arrived, so a line logged later by a callback (an `Interceptor` hook, a timer) belongs to whichever test is running then, or to none.
- `error.stack`: the error's stack, as the runtime formats it (QuickJS and V8 differ), with the paths of its frames relative to the current directory like `location.file`, so editors and CI can link both the same way. Frames whose path the source map gives without a directory are kept as they are. The console output prints the same frames.
- `error.matcher`, `error.expected`, `error.actual`: for a failed comparison, the matcher and the two values, formatted as in the printed diff (without the `undefined` properties the matcher ignores).

## Streaming Results

With `--reporter ndjson`, `frida-test` writes one JSON object per line to stdout while the run happens, for tools that follow a run live, such as an editor integration or a CI job that annotates failures. Everything it prints for people (results, summary, logs) goes to stderr instead. On the local device, where a spawned program would otherwise write into stdout, `--stdio` defaults to `pipe` with this reporter, and the program's output becomes `target-output` records.

Every record has a `type`:

| `type`          | When                                                                                               | Fields                                                                                                                                              |
| --------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run-start`     | A run begins; again for every re-run in watch mode                                                 |                                                                                                                                                     |
| `plan`          | The agent starts its tests (with `--isolate`, once per file)                                       | `suites`: `{ name, tests }` for each suite                                                                                                          |
| `suite-start`   | A suite begins                                                                                     | `name`                                                                                                                                              |
| `test-start`    | A test begins                                                                                      | `suite`, `path`, `location`                                                                                                                         |
| `output`        | The agent logged a line                                                                            | `level`, `text`; and, if something was running, `suite`, `path`, `step` (`test`, `beforeEach`, `afterEach`, `beforeAll`, `afterAll`) and `location` |
| `target-output` | A spawned program wrote to stdout or stderr                                                        | `pid`, `fd` (1 or 2), `text`                                                                                                                        |
| `test`          | A test's result                                                                                    | `suite`, `path`, and the test's result fields (`name`, `status`, `durationMs`, and `failureReason`, `error`, `location`, `output` where they apply) |
| `suite`         | A suite finished                                                                                   | `name`, `status`, and its result tree in `result`                                                                                                   |
| `run-end`       | The run is over                                                                                    | `total`, `passed`, `failed`, `skipped`, `durationMs`, and `incomplete` and `aborted` for an aborted run                                             |
| `error`         | The run failed as a whole (the agent did not load, the target could not be attached, `-t` was hit) | `message`                                                                                                                                           |

`path` holds the names from the suite's top-level `describe()` down to the test. Every test gets exactly one `test` record: those that ran when they finish, and the others (skipped, filtered out, or not run because their `describe()` failed or the run was aborted) when their suite finishes.

```sh
frida-test -U -f org.owasp.mastestapp --reporter ndjson ./tests 2>/dev/null | jq -c 'select(.type == "test" and .status == "failed")'
```
