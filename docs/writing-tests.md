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

## Setup and Teardown

Use `beforeEach()` / `afterEach()` and `beforeAll()` / `afterAll()` to run code before or after tests. They can be declared at the top level of a file or inside a `describe()` block:

- `beforeEach()` / `afterEach()`: Run before/after every `it()` in the same and nested `describe()` blocks.
- `beforeAll()` / `afterAll()`: Run once before/after all tests in the same `describe()` block (or, at the top level, once before/after the whole file).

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

That timeout is enforced inside the target, so it can only fire while the agent's JavaScript thread is free. A test that blocks the thread (a synchronous endless loop, a native call that never returns) is caught by the host instead: if the agent sends nothing for 5 seconds past a step's timeout, `frida-test` reports that test (or hook) as failed with `failureReason: "timeout"`, reports every test after it as not run (`failureReason: "incomplete"`), and ends the run. Because a blocked thread also blocks any agent loaded later, the target is of no further use: a spawned target is killed, and `frida-test` detaches from an attached one. The environment variable `FRIDA_TEST_WATCHDOG_GRACE_MS` changes the 5 seconds: lower it only for tests whose steps answer fast, as a target that is merely slow is then reported as blocked.

## Crashes

If the target dies or detaches while a test runs, `frida-test` reports that test (or hook) as failed with `failureReason: "crashed"` and the reason (and Frida's crash summary, when there is one), reports every test after it as not run, and ends the run with the summary of what did run. Before each test and hook, the agent waits for the host to acknowledge that it is starting, so the blame lands on the step that was actually running even when messages still in flight are lost with the process.

To keep one crashing or blocking file from taking the others with it, run with [`--isolate`](./cli.md#isolating-test-files).
