# Results

Full page: [Reports](https://github.com/bernhste/frida-test/blob/main/docs/reports.md).

## Exit Code

`0`: every test passed or was skipped. `1`: a test failed, or the run itself failed (bad arguments, no test file, the target could not be attached), or it was aborted (a crash, a blocked agent, `-t`). `130` or `143`: the run was interrupted by Ctrl+C or `SIGTERM`, and wrote no JSON report.

## Reporters

| `--reporter`       | Prints                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| `pretty` (default) | Every suite and test, and what the agent logs                                                             |
| `failures`         | Only what failed, and the summary. The right one for a large suite and for reading the output as an agent |
| `ndjson`           | One JSON record per line on stdout while the run happens; everything for people goes to stderr            |

`FRIDA_TEST_REPORTER` sets the reporter when the option is not given. The exit code and the JSON report are the same with every reporter.

A failure of the `failures` reporter:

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

- `Output:` is what the failed test logged with `console.*`, also from its `beforeEach`/`afterEach` hooks. Lines of tests that passed, and lines logged outside a test (in `beforeAll`/`afterAll` or when a file loads), are not printed: use `pretty` to see them.
- A `describe` that threw, or whose `beforeAll` threw, is printed once, with the number of its tests that failed with it.
- A failed `afterAll` is printed as `afterAll hook` of its `describe`.

## JSON Report

`-o report.json` writes the counts (`total`, `passed`, `failed`, `skipped`), `durationMs` and a result tree per suite in `testSuitesResults`. Each node has `name`, `status` (`passed`, `failed`, `skipped`) and `durationMs`, and where they apply:

- `error`: the message and `stack`, and for a failed comparison `matcher`, `expected` and `actual`
- `failureReason`: `timeout`, `crashed`, or `incomplete` for a test that never ran
- `location`: `{ file, line, column }` of the `it()` or `describe()` call
- `output`: what the test logged, as `{ level, text }`
- An error that starts with `Uncaught in a callback:` was thrown by a callback while this test ran, maybe one of an earlier test
- `children`: the nested suites and tests

```sh
jq '[.. | objects | select(.status == "failed" and .error) | {name, failureReason, error: .error.message}]' report.json
```

## Aborted Runs

| What happened                         | What is reported                                                                                                      |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| A test or hook did not settle in time | That test fails with `failureReason: "timeout"`. The run goes on                                                      |
| A test blocked the agent's thread     | That test fails with `failureReason: "timeout"`, every test after it is `incomplete`, the run ends with `Run aborted` |
| The time of `-t` was over             | The test that was running fails with `failureReason: "timeout"`, the rest is `incomplete`, the run ends               |
| The target died or detached (a crash) | That test fails with `failureReason: "crashed"` and Frida's crash summary, the rest is `incomplete`, the run ends     |

After an aborted run, the first failure is the one to fix: the `incomplete` tests did not run at all. Run again with `--isolate` to get the results of the other files.

## Trusting a Result

The results and the exit code come from the agent, so from the test files. A green run says nothing about test files nobody reviewed ([Security](https://github.com/bernhste/frida-test/blob/main/docs/security.md)).
