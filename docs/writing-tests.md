# Writing Tests

[← Back to README](../README.md)

Tests follow the Behavior-Driven Development (BDD) pattern. They use the describe-it-expect structure to describe the expected behavior:

- `describe()`: Defines a test suite or a specific component's behavior.
- `test()` or `it()`: Describes a specific requirement or expected outcome.
- `expect()`: Validates that the actual output matches the expected behavior (see [Matchers](./matchers.md)).

```typescript
describe("Classloader", () => {
  it("should throw an exception if the class is not available.", () => {
    expect(() => {
      ClassLoader.loadSync("badClass");
    }).toThrow(new Error("Class 'badClass' is not available."));
  });
});
```

Tests can be nested to any depth and can be synchronous or asynchronous.

- **Call `describe()` and `it()` while the file loads**, not in a test or a timer. A call after the run has started registers nothing and fails the run: it is listed in the suite `(registered too late)`. A call after the end of the run isn't noticed.
- **A test file or a `describe()` without any test fails.** Use `describe.skip()` or `it.skip()` for tests that a target can't run, e.g. `const describeJava = Java.available ? describe : describe.skip`.
- **`await` or `return` every promise in a test.** An assertion with `.resolves` or `.rejects` that isn't awaited is awaited at the end of its test. Any other promise that nobody awaits is lost: Frida doesn't report its rejection, so the test passes.
- **`rpc.exports`** that the code under test sets while the files load is kept, so tests can call it. The names `runTests` and `dispose` are reserved.

## Errors in Callbacks

An error that a callback throws (a timer, `Interceptor`, `NativeCallback`, a replaced Java method) doesn't reach the code of the test. `frida-test` fails the test or hook that is running at that time, with the message `Uncaught in a callback: ...`. An error that arrives while nothing runs fails the run as the suite `(outside of a test)`.

So a test has to wait for its callbacks, or an assertion in one can fail in the test after it. A callback that never runs fails nothing: record its calls with a [mock](./mocking.md), and check that there were any.

## Java Code on Android

`Java` comes from the package `frida-java-bridge` (and `ObjC` from `frida-objc-bridge`): install it in your project and import it in the test file. Then use `Java.use()` directly in the tests, without `Java.perform()`:

```typescript
import Java from "frida-java-bridge";

describe("Activity", () => {
  it("knows its class name", () => {
    expect(Java.use("android.app.Activity").$className).toBe("android.app.Activity");
  });
});
```

If the test files use the bridge, `frida-test` waits until the app can run Java code before it starts the tests, at most 10 seconds. With `--pause` it doesn't wait, as the app only starts when a test calls [`fridaTest.resume()`](./mocking.md#resuming-a-paused-target): call `Java.perform()` after that.

## Setup and Teardown

Use `beforeEach()` / `afterEach()` and `beforeAll()` / `afterAll()` to run code before or after tests. They can be declared at the top level of a file or inside a `describe()` block:

- `beforeEach()` / `afterEach()`: Run before/after every `it()` in the same and nested `describe()` blocks.
- `beforeAll()` / `afterAll()`: Run once before/after all tests in the same `describe()` block (or, at the top level, once before/after the whole file).

Hooks at the top level of a test file only apply to this file. Those at the top level of a module that test files import, such as a `setup.ts`, apply to all test files of the run. Hooks only run if a test runs that they apply to.

Hooks declared in an outer `describe()` also apply to tests in nested `describe()` blocks. `beforeEach` hooks run outer-to-inner; `afterEach` hooks run inner-to-outer.

```typescript
describe("ClassLoader", () => {
  let loader: ClassLoader;

  beforeAll(() => {
    loader = new ClassLoader();
  });

  beforeEach(() => {
    loader.reset();
  });

  afterEach(() => {
    loader.clearCache();
  });

  afterAll(() => {
    loader.destroy();
  });

  it("should load a known class", () => {
    expect(loader.load("com.example.Foo")).toBeDefined();
  });
});
```

## Skipping and Focusing Tests

- `describe.skip()` / `it.skip()` (alias: `test.skip()`): registers the suite/test but never runs it. It's reported with a `skipped` status instead of `passed`/`failed`.
- `describe.only()` / `it.only()` (alias: `test.only()`): runs only the marked suites/tests (and anything nested inside them); every other suite/test is reported as `skipped`.
- `.skip` wins over an `.only` inside it. An `.only` that leaves no test to run, because its tests are skipped, doesn't skip the other tests.
- A `describe()` that throws while it registers its tests fails the run, also when `-g` or an `.only` elsewhere skips it, as nobody can tell which tests it would have had.

```typescript
describe("ClassLoader", () => {
  it.skip("is not ready yet", () => {
    /* ... */
  });
  it.only("is the only thing that runs right now", () => {
    /* ... */
  });
});
```

> [!WARNING]
> `frida-test` bundles every `*.test.ts` file under the given directories into a single agent with a single test registry. `.only` is evaluated across that whole registry, not just the current file: marking one test `.only` skips every other test in every other file in the run. Treat it as a local, temporary debugging aid and don't commit it.

## Filtering Tests by Name

To run some tests without editing the source, pass `-g`/`--grep <regex>`. Only the tests whose full name matches run; the full name is the names of the enclosing `describe()` blocks and the test's own name, joined by spaces, and it is matched case-insensitively, as in Jest's `--testNamePattern`. The other tests are reported as `skipped`, and the hooks of a `describe()` without a matching test don't run. The filter combines with `.only` and `.skip`.

```sh
# runs "ClassLoader should load a known class", skips "ClassLoader should throw ..."
frida-test -U -f org.owasp.mastestapp -g "load a known" ./tests
```

## Timeouts

Every test and hook (`beforeEach`/`afterEach`/`beforeAll`/`afterAll`) fails if it doesn't settle within 5 seconds, so a single hang can't block the rest of the run until the global `-t`/`--timeout` is hit. Override it per test with a third argument to `it()`/`test()`:

```typescript
it("finishes a slow native call", async () => {
  await someSlowNativeCall();
}, 15_000); // 15s timeout for this test only
```

On a slow machine, e.g. in CI, multiply these timeouts instead of changing the tests: `--timeout-factor 4` or `FRIDA_TEST_TIMEOUT_FACTOR=4` turns the 5 seconds into 20 and the 15 seconds above into 60. The factor applies to every test and hook. It doesn't change `-t`/`--timeout`, which limits the whole run, or what a test waits for in its own code, such as a polling loop with its own limit.

That timeout is enforced inside the target, so it can only fire while the agent's JavaScript thread is free. A test that blocks the thread for longer than its timeout fails once it returns, so give a slow synchronous test a timeout of its own. One that never returns (an endless loop, a native call that hangs) is caught by the host instead: if the agent sends nothing for 5 seconds past a step's timeout, `frida-test` reports that test (or hook) as failed with `failureReason: "timeout"`, reports every test after it as not run (`failureReason: "incomplete"`), and ends the run. Because a blocked thread also blocks any agent loaded later, the target is of no further use: a spawned target is killed, and `frida-test` detaches from an attached one. The environment variable `FRIDA_TEST_WATCHDOG_GRACE_MS` changes the 5 seconds: lower it only for tests whose steps answer fast, as a target that is merely slow is then reported as blocked.

Code at the top level of a test file isn't a test and has no timeout of its own, only the limit for the start (see [`-t`](./cli.md#options)). Android also kills a spawned app whose start takes longer than about 10 seconds. Do slow work in `beforeAll()`.

## Crashes

If the target dies or detaches while a test runs, `frida-test` reports that test (or hook) as failed with `failureReason: "crashed"` and the reason (and Frida's crash summary, when there is one), reports every test after it as not run, and ends the run with the summary of what did run. Before each test and hook, the agent waits for the host to acknowledge that it is starting, so the blame lands on the step that was actually running even when messages still in flight are lost with the process.

An Objective-C exception (`NSException`) that nobody catches also ends the app, so `toThrow()` can't test for it.

To keep one crashing or blocking file from taking the others with it, run with [`--isolate`](./cli.md#isolating-test-files).
