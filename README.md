# frida-test

[![Verify](https://github.com/bernhste/frida-test/actions/workflows/verify.yml/badge.svg)](https://github.com/bernhste/frida-test/actions/workflows/verify.yml)
[![Test Android](https://github.com/bernhste/frida-test/actions/workflows/test-android.yml/badge.svg)](https://github.com/bernhste/frida-test/actions/workflows/test-android.yml)
[![Test iOS Simulator](https://github.com/bernhste/frida-test/actions/workflows/test-ios.yml/badge.svg)](https://github.com/bernhste/frida-test/actions/workflows/test-ios.yml)
[![npm version](https://img.shields.io/npm/v/frida-test.svg)](https://www.npmjs.com/package/frida-test)

A small, Jest-like test framework for Frida agents. Your tests run **inside the target process** on the actual device, so they can use `Process`, `Module`, `Interceptor` and the rest of Frida's API, and Java and Objective-C through the packages `frida-java-bridge` and `frida-objc-bridge`. It was originally developed to test the Frida agent code used in [frooky](https://github.com/cpholguera/frooky).

## Installation

```sh
npm install --save-dev frida-test @types/frida-gum @types/node
```

Then add the types to your `tsconfig.json`, so the test globals (`describe`, `it`, `expect`, ...), Frida's API and `console` are known:

```json
{
  "compilerOptions": {
    "types": ["frida-test", "frida-gum", "node"]
  }
}
```

## Writing a Test

Put your tests in files named `*.test.ts`:

```typescript
// tests/classloader.test.ts
describe("ClassLoader", () => {
  beforeEach(() => {
    ClassLoader.reset();
  });

  it("should load a known class", () => {
    expect(ClassLoader.loadSync("com.example.Foo")).toBeDefined();
  });

  it("should throw if the class is not available", () => {
    expect(() => ClassLoader.loadSync("badClass")).toThrow("Class 'badClass' is not available.");
  });
});
```

Tests can be nested and can be synchronous or asynchronous. Besides `describe`, `it`/`test` and `expect`, you get `beforeEach`/`afterEach`/`beforeAll`/`afterAll`, `.skip`/`.only`, Jest-style matchers, and mocks and spies (`fridaTest.fn()`, `fridaTest.spyOn()`).

## Running Tests

`frida-test` collects every `*.test.ts` file below the given directories, compiles them into one Frida agent, runs it in the target and prints the results. The device and target options are the same as in Frida's own CLI:

```sh
# Spawn an Android app on a USB device and run the tests in ./tests
frida-test -U -f org.owasp.mastestapp ./tests

# Attach to a running iOS app by identifier
frida-test -U -N org.owasp.mastestapp.MASTestApp-iOS ./tests

# Re-run on every change, and write a JSON report
frida-test -U -f org.owasp.mastestapp --watch -o report.json ./tests
```

Run `frida-test --help` for all options. For a large suite, `--reporter failures` (or `FRIDA_TEST_REPORTER=failures`) prints only what failed and the summary (see [Reporters](./docs/reports.md#reporters)). The command exits with `0` when every test passed, and with `1` when a test failed or the run itself failed, so a CI job only needs to check for a non-zero exit code.

## Documentation

| Topic                                    | Contents                                                                                                                                                        |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Writing Tests](./docs/writing-tests.md) | Suites and tests, Java code on Android, setup and teardown hooks, skipping and focusing, filtering by name, timeouts, crashes                                   |
| [Matchers](./docs/matchers.md)           | All matchers, the `.not`/`.resolves`/`.rejects` modifiers, how Frida values and Java/ObjC objects are compared, failure diffs                                   |
| [Mocking](./docs/mocking.md)             | Mock functions and spies, resuming a paused target with `fridaTest.resume()`                                                                                    |
| [Running Tests](./docs/cli.md)           | All `frida-test` options and environment variables, watch mode, isolating test files, choosing the JS runtime, agent bundling, exit codes, `frida-test-compile` |
| [Reports](./docs/reports.md)             | The reporters (`--reporter pretty\|failures\|ndjson`, `FRIDA_TEST_REPORTER`), the JSON report (`-o`) and streaming NDJSON results                               |
| [Security](./docs/security.md)           | What a test file can do, what `frida-test` protects against, and running test files you did not write                                                           |

To let a coding agent write and run the tests, give it the [skill for users of `frida-test`](./skills/README.md).

## Thanks

Thanks to [Redguard](https://www.redguard.ch/en/) and [OWASP Mobile Application Security (MAS)](https://mas.owasp.org/) for supporting the development of `frida-test`.
