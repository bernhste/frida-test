# frida-test Documentation

[![Test Android](https://github.com/bernhste/frida-test/actions/workflows/test-android.yml/badge.svg)](https://github.com/bernhste/frida-test/actions/workflows/test-android.yml)
[![Test iOS Simulator](https://github.com/bernhste/frida-test/actions/workflows/test-ios.yml/badge.svg)](https://github.com/bernhste/frida-test/actions/workflows/test-ios.yml)

This is a small test framework which runs on the target. It is used to unit test Frida code running on actual devices. It was originally developed to test the Frida agent code used in [frooky](https://github.com/cpholguera/frooky).

The following chapters explain how to write and run tests.

## Installation

```sh
npm install --save-dev frida-test
```

After the installation, import the type `frida-test` into your project by adding the following configuration to the `tsconfig.json`:

```json
{
  "compilerOptions": {
    "types": ["frida-test"]
  }
}
```

## Writing Tests

Tests follow the Behavior-Driven Development (BDD) pattern. They use the describe-it-expect structure to describe the expected behavior.

The basic syntax is:

- `describe()`: Defines a test suite or a specific component's behavior.
- `test()` or `it()`: Describes a specific requirement or expected outcome.
- `expect()`: Validates that the actual output matches the expected behavior.

```typescript
describe('Classloader', () => {
  it('should throw an exception if the class is not available.', () => {
    expect(() => {
      ClassLoader.loadSync('badClass')
    }).toThrow(new Error("Class 'badClass' is not available."));
  })
});
```

Tests can be nested to any depth and can be synchronous or asynchronous.

### Skipping and Focusing Tests

- `describe.skip()` / `it.skip()` (alias: `test.skip()`): registers the suite/test but never runs it. It's reported with a `skipped` status instead of `passed`/`failed`.
- `describe.only()` / `it.only()` (alias: `test.only()`): runs only the marked suites/tests (and anything nested inside them); every other suite/test is reported as `skipped`.

```typescript
describe('ClassLoader', () => {
  it.skip('is not ready yet', () => { /* ... */ });
  it.only('is the only thing that runs right now', () => { /* ... */ });
});
```

> [!WARNING]
> `frida-test` bundles every `*.test.ts` file under the given directories into a single agent with a single test registry. `.only` is evaluated across that whole registry, not just the current file — marking one test `.only` skips every other test in every other file in the run. Treat it as a local, temporary debugging aid and don't commit it.

### Filtering Tests by Name

To run some tests without editing the source, pass `-g`/`--test-name-pattern <regex>`. Only the tests whose full name matches run; the full name is the names of the enclosing `describe()` blocks and the test's own name, joined by spaces, and it is matched case-insensitively, as in Jest's `--testNamePattern`. The other tests are reported as `skipped`, and the hooks of a `describe()` without a matching test don't run. The filter combines with `.only` and `.skip`.

```sh
# runs "ClassLoader should load a known class", skips "ClassLoader should throw ..."
frida-test -U -f org.owasp.mastestapp -g "load a known" ./tests
```

### Timeouts

Every test and hook (`beforeEach`/`afterEach`/`beforeAll`/`afterAll`) fails if it doesn't settle within 5 seconds, so a single hang can't block the rest of the run until the global `-t`/`--timeout` is hit. Override it per test with a third argument to `it()`/`test()`:

```typescript
it('finishes a slow native call', async () => {
  await someSlowNativeCall();
}, 15_000); // 15s timeout for this test only
```

That timeout is enforced inside the target, so it can only fire while the agent's JavaScript thread is free. A test that blocks the thread (a synchronous endless loop, a native call that never returns) is caught by the host instead: if the agent sends nothing for 5 seconds past a step's timeout, `frida-test` reports that test (or hook) as failed with `failureReason: "timeout"`, reports every test after it as not run (`failureReason: "incomplete"`), and ends the run. Because a blocked thread also blocks any agent loaded later, the target is of no further use: a spawned target is killed, and `frida-test` detaches from an attached one.

### Crashes

If the target dies or detaches while a test runs, `frida-test` reports that test (or hook) as failed with `failureReason: "crashed"` and the reason (and Frida's crash summary, when there is one), reports every test after it as not run, and ends the run with the summary of what did run. Before each test and hook, the agent waits for the host to acknowledge that it is starting, so the blame lands on the step that was actually running even when messages still in flight are lost with the process.

To keep one crashing or blocking file from taking the others with it, run with [`--isolate`](#isolating-test-files).

## Matchers

`expect(actualValue)` returns a `Matchers` object which we can use to test for the expected value. Use the following functions to do that:

| Matcher | Description |
| --- | --- |
| `.toBe(value)` | Strict equality (`===`) |
| `.toEqual(value)` | Deep equality; properties whose value is `undefined` are ignored |
| `.toBeTruthy()` | Value is truthy |
| `.toBeFalsy()` | Value is falsy |
| `.toBeNull()` | Value is strictly `null` |
| `.toBeDefined()` | Value is not `undefined` |
| `.toBeUndefined()` | Value is `undefined` |
| `.toBeNaN()` | Value is `NaN` |
| `.toBeGreaterThan(value)` | Numeric value is greater than `value` |
| `.toBeGreaterThanOrEqual(value)` | Numeric value is greater than or equal to `value` |
| `.toBeLessThan(value)` | Numeric value is less than `value` |
| `.toBeLessThanOrEqual(value)` | Numeric value is less than or equal to `value` |
| `.toBeCloseTo(value, numDigits?)` | Numeric value is within `10^-numDigits / 2` of `value` (`numDigits` defaults to `2`) |
| `.toBeInstanceOf(Class)` | Value is an `instanceof Class` |
| `.toHaveLength(value)` | Value has a numeric `.length` equal to `value` |
| `.toMatch(expected)` | String contains the substring `expected`, or matches the `RegExp` `expected` |
| `.toHaveProperty(keyPath, value?)` | Value has a property at `keyPath` (a dot path like `"a.b.0"` or an array like `["a", "b", 0]`); checked with deep equality against `value` when given |
| `.toMatchObject(value)` | Value recursively contains at least the properties in `value` (deep subset match); arrays must match length-for-length |
| `.toContain(value)` | Array, `Set`, or string contains `value` (array/`Set` items compared with `===`) |
| `.toContainEqual(value)` | Array or `Set` contains an item deeply equal to `value` |
| `.toThrow(errorMatch?)` | Function throws; `errorMatch` can be a substring, a `RegExp` matched against the message, an `Error` instance (message equality only), or an `Error` class (`instanceof` check) |
| `.toHaveBeenCalled()` | Mock/spy was called at least once |
| `.toHaveBeenCalledTimes(count)` | Mock/spy was called exactly `count` times |
| `.toHaveBeenCalledWith(...expected)` | Mock/spy was called (at any point) with the expected arguments |
| `.toHaveBeenLastCalledWith(...expected)` | Mock/spy's most recent call had the expected arguments |
| `.toHaveBeenNthCalledWith(n, ...expected)` | Mock/spy's `n`th call (1-indexed) had the expected arguments |

> [!NOTE]
> `frida-test` tests itself. So for examples of all matchers and more, have a look at the `*.test.ts` files located in the [test folder](./tests/).

The matchers that compare deeply (`toEqual`, `toMatchObject`, `toContainEqual`, `toHaveProperty` with a value, and the `toHaveBeenCalledWith` family) compare values that hold their value internally, without own enumerable properties, by value: Frida's `NativePointer` (by address, with `.equals()`), `Int64` and `UInt64` (by value), and `ArrayBuffer` and `DataView` (by their bytes). Values of different types are never equal, so `ptr(1)` does not equal `int64(1)`. A pointer is compared by its address, not by the memory it points to. `Module` and `DebugSymbol` are compared by their fields, in QuickJS as in V8. Errors are compared by `name` and `message` besides their own properties, not by where they were created.

Wrappers from `frida-java-bridge` and `frida-objc-bridge` stand for live objects in the VM, and are equal when they refer to the same object: Java objects as JNI `IsSameObject` tells (two wrappers of one object, e.g. after `Java.cast()`, are equal although their JNI references differ), Java classes (`Java.use()`) when they are the same class, and ObjC objects by their `handle`. Their contents are not compared, as that would run the app's `equals()` or `isEqual:` inside the assertion: two distinct `java.lang.String`s with the same text are not equal. To compare contents, do so explicitly, e.g. `expect(a.equals(b)).toBe(true)` or `expect(a.toString()).toBe(b.toString())`. As two wrappers of one object are different JavaScript objects, use `toEqual`, not `toBe`, to check that they refer to the same object.

When a matcher that compares two values fails (`toBe`, `toEqual`, `toMatch`, `toMatchObject`, `toHaveProperty` with a value, and the `toHaveBeenCalledWith` family), `frida-test` prints a line diff of the expected and received values under the error, as Jest does. The values are printed one property per line with sorted keys, and keep what `JSON.stringify` loses: `undefined`, `NaN`, `-0`, `Map`, `Set`, `ArrayBuffer` and `DataView` (as hex bytes), circular references, and Frida's `NativePointer`, `Int64` and `UInt64` (as `ptr("0x…")`, `int64("…")`, `uint64("…")`). For the matchers that ignore properties whose value is `undefined` (`toEqual`, `toHaveProperty` with a value, and the `toHaveBeenCalledWith` family), those properties are left out of both values, so the diff shows only the differences that made the assertion fail; `undefined` is still printed where it is the value compared, such as an array item or the value itself. A negated assertion (`.not`) has no diff. Assertion failures are thrown as `AssertionError`, a subclass of `Error`. The console prints a failure's message once, then the diff, then the frames of its stack. Values in a failure's message are formatted the same way, and arrays, objects, `Map`s and `Set`s in it are cut after their first 100 items. The console prints each suite's results as one block on stdout, failures included, so a CI log that merges stdout and stderr keeps every failure under its test; stderr carries `frida-test`'s own warnings and errors.

### Modifiers

| Modifier | Description |
| --- | --- |
| `.not` | Inverts the assertion result, e.g. `expect(2 + 2).not.toBe(5)` |
| `.resolves` | Unwraps a resolved promise so a matcher applies to its value; the assertion must be `await`ed. The received value must actually be a `Promise` - it fails otherwise |
| `.rejects` | Unwraps a rejected promise so a matcher applies to its reason; the assertion must be `await`ed. The received value must actually be a `Promise` - it fails otherwise |

```typescript
await expect(fetchUser(1)).resolves.toEqual({ id: 1, name: 'Ada' });
await expect(fetchUser(-1)).rejects.toThrow('not found');

// modifiers compose:
await expect(fetchUser(1)).resolves.not.toBeNull();
```

## Mocking

`frida-test` mocks and spies follow the same API shape as Jest's mock functions.

- `fn(implementation?)`: creates a standalone mock function, optionally backed by `implementation`.
- `spyOn(object, methodName)`: replaces `object[methodName]` with a mock that calls through to the original method by default, and can be restored later.

Both forms return the same `Mock` type:

```typescript
const mock = fridaTest.fn((a: number, b: number) => a + b);
mock(1, 2);

expect(mock).toHaveBeenCalledWith(1, 2);
mock.mock.calls;       // [[1, 2]]
mock.mock.results;     // [{ type: "return", value: 3 }]

mock.mockReturnValue(42);       // set a default return value
mock.mockReturnValueOnce(99);   // ...for just the next call
mock.mockResolvedValue(value);  // wraps value in Promise.resolve()
mock.mockRejectedValue(error);  // wraps error in Promise.reject()
mock.mockImplementation(impl);    // replace the implementation
mock.mockImplementationOnce(impl); // ...for just the next call

mock.mockClear();   // reset calls/results, keep the implementation
mock.mockReset();   // reset calls/results and drop the implementation
mock.mockRestore(); // reset like mockReset(); for spyOn(), also restores the original method
```

```typescript
describe('Logger', () => {
  it('should call the underlying console method', () => {
    const spy = fridaTest.spyOn(console, 'log').mockImplementation(() => undefined);
    logMessage('hello');
    expect(spy).toHaveBeenCalledWith('hello');
    spy.mockRestore();
  });
});
```

### Resuming a Paused Target

`fridaTest.resume()` resumes a target that `frida-test --pause` spawned and kept paused, and resolves once it runs. It lets a test install hooks before any of the app's code runs, then start the app and check what the hooks saw:

```typescript
it('sees the first call to open()', async () => {
  const calls = fridaTest.fn();
  Interceptor.attach(Module.getGlobalExportByName('open'), { onEnter: (args) => calls(args[0].readUtf8String()) });
  await fridaTest.resume();
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(calls).toHaveBeenCalled();
});
```

When the target is already running (attached, spawned without `--pause`, or resumed by an earlier test), `fridaTest.resume()` resolves right away. Without `--pause`, nothing changes: the target is resumed as soon as the agent has loaded. The promise only resolves when `frida-test` runs the agent; an agent built with `frida-test-compile` and loaded by another host waits forever for the host's answer.

### Setup and Teardown

Use `beforeEach()` / `afterEach()` and `beforeAll()` / `afterAll()` to run code before or after tests. They can be declared at the top level of a file or inside a `describe()` block:

- `beforeEach()` / `afterEach()`: Run before/after every `it()` in the same and nested `describe()` blocks.
- `beforeAll()` / `afterAll()`: Run once before/after all tests in the same `describe()` block (or, at the top level, once before/after the whole file).

Hooks declared in an outer `describe()` also apply to tests in nested `describe()` blocks. `beforeEach` hooks run outer-to-inner; `afterEach` hooks run inner-to-outer.

```typescript
describe('ClassLoader', () => {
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

  it('should load a known class', () => {
    expect(loader.load('com.example.Foo')).toBeDefined();
  });
});
```

## Running Tests

`frida-test` takes one or more directories, collects every `*.test.ts` file below them, compiles them together with the framework agent, and runs the resulting agent on the target.

```sh
frida-test [options] <dir...>
```

The device, target and session options are those of Frida's own CLI with the test directories. Like `frida`, `frida-test` uses the local device unless told otherwise, and reads these environment variables:

| Environment variable | Description |
| --- | --- |
| `FRIDA_DEVICE` | The device ID to use when none of `-D`, `-U`, `-R` and `-H` is given |
| `FRIDA_HOST` | The remote frida-server to use when none of `-D`, `-U`, `-R` and `-H` is given and `FRIDA_DEVICE` is not set |
| `FRIDA_CERTIFICATE`, `FRIDA_ORIGIN`, `FRIDA_TOKEN` | Defaults for `--certificate`, `--origin` and `--token` |
| `FRIDA_DEVICE_OPTIONS` | Device options, as with `--device-option`, separated by spaces (shell quoting applies) |

Like `frida`, `-D` and `-f` take one value: given twice, the last one counts. Remote options (`--certificate`, `--origin`, `--token`, `--keepalive-interval`) only apply with `-R` or `-H`.

### Options

| Option | Description |
| --- | --- |
| `-D, --device <id>` | Connect to device with the given ID |
| `-U, --usb` | Connect to USB device |
| `-R, --remote` | Connect to remote frida-server |
| `-H, --host <host>` | Connect to remote frida-server on HOST |
| `--certificate <cert>` | Speak TLS with HOST, expecting CERTIFICATE |
| `--origin <origin>` | Connect to remote server with "Origin" header set to ORIGIN |
| `--token <token>` | Authenticate with HOST using TOKEN |
| `--keepalive-interval <interval>` | Set keepalive interval in seconds, or 0 to disable (defaults to -1) |
| `--device-option <option>` | Override a backend-specific option, such as `control-endpoint=(string)localabstract:/my-frida-server` (types: `string`, `bool`, `int`) |
| `-f, --file <target>` | Spawn FILE |
| `-F, --attach-frontmost` | Attach to frontmost application |
| `-n, --attach-name <name>` | Attach to NAME |
| `-N, --attach-identifier <id>` | Attach to IDENTIFIER |
| `-p, --attach-pid <pid>` | Attach to PID |
| `--stdio <inherit\|pipe>` | Stdio behavior when spawning (defaults to `inherit`); with `pipe`, the program's output is printed by `frida-test` |
| `--env <KEY=VALUE>` | Set an environment variable when spawning (may be used multiple times) |
| `--aux <option>` | Set aux option when spawning, such as `uid=(int)42` (types: `string`, `bool`, `int`) |
| `--realm <native\|emulated>` | Realm to attach in |
| `--exceptor <full\|handler-only\|off>` | Configure the exception handling mode |
| `--disable-unwind-broker` | Disable the unwind broker |
| `--disable-exit-monitor` | Disable the exit monitor. Messages a test sends right before the target exits can then get lost |
| `--disable-thread-suspend-monitor` | Disable the thread suspend monitor |
| `--linker-notifier-offset <offset>` | Add a linker notifier OFFSET (may be specified multiple times) |
| `-o, --out <path>` | Path of the output file for JSON reporter (default: disabled) |
| `-g, --test-name-pattern <regex>` | Run only the tests whose full name matches REGEX, case-insensitively; the others are reported as skipped (see [Filtering Tests by Name](#filtering-tests-by-name)) |
| `--reporter <pretty\|ndjson>` | `ndjson` streams one JSON record per line to stdout, and prints for people to stderr (default: `pretty`; see [Streaming Results](#streaming-results)) |
| `-t, --timeout <s>` | Abort the run after this many seconds (default: `600`, `0` disables) |
| `-d, --delay <s>` | Start running the test suites after this many seconds (default: `0`) |
| `--runtime <qjs\|v8>` | Script runtime to run the tests in (default: Frida's default, QuickJS) |
| `--isolate` | Run each test file in a freshly spawned target, killed afterwards (requires `-f`; see [Isolating Test Files](#isolating-test-files)) |
| `--pause` | Leave the spawned target paused until a test calls [`fridaTest.resume()`](#resuming-a-paused-target); resumed after the run if no test did (requires `-f`) |
| `--kill-on-exit` | Kill the spawned target when the run is over |
| `-k, --keep` | Keep the generated agent bundle in `.frida-test-cache/` |
| `-w, --watch` | Re-run on changes to `<dir...>`, reusing the spawned/attached target (see [Watch Mode](#watch-mode)) |
| `-v, --verbose` | Enable verbose logging |
| `-h, --help` | Shows the help message |

### Watch Mode

With `-w`/`--watch`, after the first run `frida-test` keeps the target process attached and watches `<dir...>` for changes. On a change it re-collects the test suites (so added/removed files are picked up), rebundles (reusing the [bundle cache](#agent-bundle-caching) for anything unchanged), and reloads the bundle into the *same* attached process - no re-spawn, no re-attach, no `-d` delay - before re-running and printing a fresh summary. Changes that arrive while a run is already in progress are coalesced into a single follow-up run rather than queued one-by-one. If a suite throws while the bundle loads (for example by touching `ObjC.classes` at the top level on Android), the error and its stack are printed and watching continues, including when this happens on the first run; the next save re-runs. Press Ctrl+C to stop.

If a run [crashes](#crashes) the target or [blocks the agent's thread](#timeouts), the target can't run another agent, so watch mode stops with an error; restart `frida-test` to continue. `--watch` can't be combined with `--isolate`.

### Isolating Test Files

By default every test file runs in one agent inside one target process, so state left behind by one file (hooks, patched memory, app state) is visible to the next, and a file that throws while loading, crashes the target, or blocks the agent's thread stops all of them. With `--isolate`, `frida-test` bundles each test file on its own and runs it in a target spawned for it (`-f`), which it kills once the file has run. A file that fails to load is reported as a failed suite named after the file, and the other files still run. The summary, JSON report and exit code cover all files together. Spawning a process per file makes the run slower.

### Choosing the JavaScript Runtime

`--runtime qjs` or `--runtime v8` loads the agent into that GumJS runtime, to test code whose behaviour differs between them (performance, `Error.stack` format, language features). Without it, Frida picks its default runtime (QuickJS).

### JSON Report

`-o <path>` writes the run's summary as JSON: counts (`total`, `passed`, `failed`, `skipped`), `durationMs`, and a result tree per suite in `testSuitesResults` (each node with `name`, `status` of `passed`, `failed` or `skipped`, `durationMs`, and `error` and `children` where they apply). A failed node may also carry `failureReason`: `timeout`, `crashed`, or `incomplete` for a test that never ran because the run was aborted. A run that was cut short by a crash or a blocked agent also has `aborted` (`{ reason, message }`) and `incomplete` (the number of tests that never ran, already included in `failed`).

Each node may also carry:

- `location`: where the test or `describe()` was declared, as `{ file, line, column }`, with `file` relative to the current directory. It points at the call in the `*.test.ts` file, also when a test is declared through a helper in another file.
- `output`: on a test, what it logged with `console.*`, including from its `beforeEach`/`afterEach` hooks, as `{ level, text }` entries (`level` is `info` for `console.log`, `warning` for `console.warn` and `error` for `console.error`). At most 1000 lines per test are kept. Output is assigned to the test that was running when it arrived, so a line logged later by a callback (an `Interceptor` hook, a timer) belongs to whichever test is running then, or to none.
- `error.stack`: the error's stack, as the runtime formats it (QuickJS and V8 differ), with the paths of its frames relative to the current directory like `location.file`, so editors and CI can link both the same way. Frames whose path the source map gives without a directory are kept as they are. The console output prints the same frames.
- `error.matcher`, `error.expected`, `error.actual`: for a failed comparison, the matcher and the two values, formatted as in the printed diff (without the `undefined` properties the matcher ignores).

### Streaming Results

With `--reporter ndjson`, `frida-test` writes one JSON object per line to stdout while the run happens, for tools that follow a run live, such as an editor integration or a CI job that annotates failures. Everything it prints for people (results, summary, logs) goes to stderr instead. On the local device, where a spawned program would otherwise write into stdout, `--stdio` defaults to `pipe` with this reporter, and the program's output becomes `target-output` records.

Every record has a `type`:

| `type` | When | Fields |
| --- | --- | --- |
| `run-start` | A run begins; again for every re-run in watch mode | |
| `plan` | The agent starts its tests (with `--isolate`, once per file) | `suites`: `{ name, tests }` for each suite |
| `suite-start` | A suite begins | `name` |
| `test-start` | A test begins | `suite`, `path`, `location` |
| `output` | The agent logged a line | `level`, `text`; and, if something was running, `suite`, `path`, `step` (`test`, `beforeEach`, `afterEach`, `beforeAll`, `afterAll`) and `location` |
| `target-output` | A spawned program wrote to stdout or stderr | `pid`, `fd` (1 or 2), `text` |
| `test` | A test's result | `suite`, `path`, and the test's result fields (`name`, `status`, `durationMs`, and `failureReason`, `error`, `location`, `output` where they apply) |
| `suite` | A suite finished | `name`, `status`, and its result tree in `result` |
| `run-end` | The run is over | `total`, `passed`, `failed`, `skipped`, `durationMs`, and `incomplete` and `aborted` for an aborted run |
| `error` | The run failed as a whole (the agent did not load, the target could not be attached, `-t` was hit) | `message` |

`path` holds the names from the suite's top-level `describe()` down to the test. Every test gets exactly one `test` record: those that ran when they finish, and the others (skipped, filtered out, or not run because their `describe()` failed or the run was aborted) when their suite finishes.

```sh
frida-test -U -f org.owasp.mastestapp --reporter ndjson ./tests 2>/dev/null | jq -c 'select(.type == "test" and .status == "failed")'
```

### Agent Bundle Caching

Bundling (`frida-compile` plus typechecking) is skipped when nothing that could change the bundle or its typecheck has changed; there is nothing to configure. Bundles are kept in `.frida-test-cache/bundles/`. A cached bundle is used only if all of these are unchanged:

- the versions of frida-compile, frida and Node.js, and frida-test's agent runtime;
- your `tsconfig.json` and any config it `extends`;
- every TypeScript file in your project (`.ts`, `.tsx`, `.mts`, `.cts`, `.d.ts`; `node_modules` and dot-directories aside), so a change to a type-only import or a declaration file is typechecked again;
- `package.json` and the lockfile, which pin the `@types` packages;
- every file the bundle was built from, including modules under `node_modules`, listed in a manifest next to the bundle that is read from its source map.

Editing a TypeScript file the tests don't use also recompiles; that costs time, never correctness. `-k`/`--keep` always recompiles, so there's a fresh workdir to inspect.

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Every test passed (also when there are 0 tests) |
| `1` | At least one test failed (including a test that timed out, crashed the target or never ran because the run was aborted), or the run itself failed (bad arguments, the target couldn't be attached, the script was destroyed unexpectedly, the `-t` timeout was hit) |

`frida-test` uses the same exit code for both a failing run and a failed run, so a CI job only needs to check whether the command exited non-zero.

### `frida-test` Examples

```sh
# Spawn an Android app on a USB device, tests in ./tests/android and ./tests/shared
frida-test -U -f org.owasp.mastestapp ./tests/android ./tests/shared

# Attach to a running process by PID on a USB device
frida-test -U -p 4926 ./tests/android

# Attach to a running iOS app by identifier
frida-test -U -N org.owasp.mastestapp.MASTestApp-iOS ./tests/ios ./tests/shared

# Run each test file in its own freshly spawned app, in the V8 runtime
frida-test -U -f org.owasp.mastestapp --isolate --runtime v8 ./tests/android

# Hook before the app runs: the app stays paused until a test calls fridaTest.resume()
frida-test -U -f org.owasp.mastestapp --pause ./tests/startup

# Choose the device through the environment, as with frida
FRIDA_DEVICE=emulator-5554 frida-test -f org.owasp.mastestapp ./tests/android

# Connect to a remote frida-server on HOST with authentication
frida-test -H 192.168.1.10:27042 --token secret -p 4926 ./tests/shared
```

## Compiling the Agent

`frida-test` automatically bundles the test suites and compiles them together with the testing framework into a Frida agent.

If you only want to compile this agent, use `frida-test-compile`:

```sh
frida-test-compile [options] <dir...>
```

| Option | Description |
| --- | --- |
| `-o, --out <path>` | Path of the output file for JSON reporter (default: disabled) |
| `-k, --keep` | Keep the generated agent bundle in `.frida-test-cache/` |
| `-h, --help` | Shows the help message |

### `frida-test-compile` Examples

```sh
# Collects all tests in ./tests, compiles the frida-test agent, and prints it to stdout
frida-test-compile ./tests

# Collects all tests in ./tests, compiles the frida-test agent, and stores it in ./frida-test-agent.js
frida-test-compile ./tests -o ./frida-test-agent.js
```
