# Writing Tests

Full pages: [Writing Tests](https://github.com/bernhste/frida-test/blob/main/docs/writing-tests.md), [Matchers](https://github.com/bernhste/frida-test/blob/main/docs/matchers.md), [Mocking](https://github.com/bernhste/frida-test/blob/main/docs/mocking.md).

## Structure

- `describe(name, fn)`: a suite. Can be nested to any depth.
- `it(name, fn, timeoutMs?)` or `test(...)`: a test, synchronous or `async`.
- `beforeAll` / `afterAll`: once per `describe()`, or once per file at the top level. Hooks at the top level of a module that test files import (`setup.ts`) apply to all files.
- `beforeEach` / `afterEach`: around every test of the same and nested `describe()` blocks. `beforeEach` runs outer to inner, `afterEach` inner to outer.
- `describe.skip`, `it.skip`: registered, reported as `skipped`.
- `describe.only`, `it.only`: only these run, **across all files of the run**. For debugging only.

The full name of a test is the names of its `describe()` blocks and its own, joined by spaces. `-g <regex>` matches it case-insensitively.

When a `describe()` or its `beforeAll` throws, all its tests fail with it. A test file or `describe()` without any test fails, and so does a call of `describe()`, `it()` or a hook after the run has started.

## Java Code on Android

Import the bridge and use `Java.use()` directly in the tests, without `Java.perform()`:

```typescript
import Java from "frida-java-bridge";

describe("Activity", () => {
  it("knows its class name", () => {
    expect(Java.use("android.app.Activity").$className).toBe("android.app.Activity");
  });
});
```

`frida-test` waits until the app can run Java code before the tests start. With `--pause` it doesn't: call `Java.perform()` after `fridaTest.resume()`.

## Matchers

| Kind       | Matchers                                                                                                                                    |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Equality   | `toBe` (`Object.is`), `toEqual` (deep, ignores `undefined` properties), `toMatchObject` (deep subset)                                       |
| Truthiness | `toBeTruthy`, `toBeFalsy`, `toBeNull`, `toBeDefined`, `toBeUndefined`, `toBeNaN`                                                            |
| Numbers    | `toBeGreaterThan`, `toBeGreaterThanOrEqual`, `toBeLessThan`, `toBeLessThanOrEqual`, `toBeCloseTo(value, numDigits?)`                        |
| Shape      | `toBeInstanceOf`, `toHaveLength`, `toHaveProperty(keyPath, value?)`, `toMatch(substring \| RegExp)`                                         |
| Containers | `toContain` (`===`), `toContainEqual` (deep)                                                                                                |
| Errors     | `toThrow(substring \| RegExp \| Error instance \| Error class)`, on a function: `expect(() => f()).toThrow(...)`                            |
| Mocks      | `toHaveBeenCalled`, `toHaveBeenCalledTimes`, `toHaveBeenCalledWith`, `toHaveBeenLastCalledWith`, `toHaveBeenNthCalledWith(n, ...)` (from 1) |

Modifiers: `.not`, and `.resolves` / `.rejects` for a `Promise`, which must be awaited. They compose: `await expect(p).resolves.not.toBeNull()`.

## Frida Values

The deep matchers (`toEqual`, `toMatchObject`, `toContainEqual`, `toHaveProperty` with a value, `toHaveBeenCalledWith` and its family) compare `NativePointer` by address and `Int64`/`UInt64` (also a Java `long` and an `NSUInteger`) by value:

```typescript
expect(ptr("0x1000")).toEqual(ptr(4096));
expect(calls).toHaveBeenCalledWith(module.base);
```

`toBe` compares by identity, so two `NativePointer` objects with the same address are not `toBe` each other. Wrappers of Java and ObjC objects are equal when they refer to the same object in the VM. The details are in [Matchers](https://github.com/bernhste/frida-test/blob/main/docs/matchers.md).

## Mocks and Spies

```typescript
const mock = fridaTest.fn((a: number, b: number) => a + b);
mock(1, 2);
expect(mock).toHaveBeenCalledWith(1, 2);
mock.mock.calls; // [[1, 2]]
mock.mock.results; // [{ type: "return", value: 3 }]

const spy = fridaTest.spyOn(console, "log").mockImplementation(() => undefined);
spy.mockRestore(); // in afterEach(), so that it also happens when the test fails
```

- `fridaTest.fn(impl?)`: a mock function. As the recorder in an `Interceptor` callback, give it the values (`(args) => calls(args[0].readUtf8String())`): `args` and `retval` are only valid during the callback.
- `fridaTest.spyOn(object, methodName)`: replaces the method, calls through to the original by default. Not for methods of Java and Objective-C objects: set their `.implementation`, with a mock as the recorder.
- Set the behaviour with `mockReturnValue`, `mockReturnValueOnce`, `mockResolvedValue`, `mockRejectedValue`, `mockImplementation`, `mockImplementationOnce`.
- `mockClear()` resets calls and results, `mockReset()` also drops the implementation, `mockRestore()` also restores the original method of a spy.

## Hooking Before the App Starts

With `frida-test -f <app> --pause`, the app stays paused until a test calls `fridaTest.resume()`:

```typescript
it("sees the first call to open()", async () => {
  const calls = fridaTest.fn();
  Interceptor.attach(Module.getGlobalExportByName("open"), { onEnter: (args) => calls(args[0].readUtf8String()) });
  await fridaTest.resume();
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(calls).toHaveBeenCalled();
});
```

When the target already runs, `fridaTest.resume()` resolves right away.

## Timeouts

A test or hook that doesn't settle within 5 seconds fails, also one that blocks for longer and then returns. The third argument of `it()` sets another limit for one test. `--timeout-factor <n>` multiplies all of these limits for a slow machine, but not a test's own waiting loops. The limit can only fire while the agent's thread is free: a test that blocks the thread is reported by the host as timed out, and ends the run (see [results](./results.md#aborted-runs)).
