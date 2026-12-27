# Mocking

[← Back to README](../README.md)

`frida-test` mocks and spies follow the same API shape as Jest's mock functions.

- `fn(impl?)`: creates a standalone mock function, optionally backed by `impl`.
- `spyOn(object, methodName)`: replaces `object[methodName]` with a mock that calls through to the original method by default, and can be restored later. Restoring one of several spies on a method also removes those that were installed after it.

Both forms return the same `Mock` type:

```typescript
const mock = fridaTest.fn((a: number, b: number) => a + b);
mock(1, 2);

expect(mock).toHaveBeenCalledWith(1, 2);
mock.mock.calls; // [[1, 2]]
mock.mock.results; // [{ type: "return", value: 3 }]

mock.mockReturnValue(42); // set a default return value
mock.mockReturnValueOnce(99); // ...for just the next call
mock.mockResolvedValue(value); // wraps value in Promise.resolve()
mock.mockRejectedValue(error); // wraps error in Promise.reject()
mock.mockImplementation(impl); // replace the implementation
mock.mockImplementationOnce(impl); // ...for just the next call

mock.mockClear(); // reset calls/results, keep the implementation
mock.mockReset(); // reset calls/results and drop the implementation
mock.mockRestore(); // reset like mockReset(); for spyOn(), also restores the original method
```

```typescript
describe("Logger", () => {
  let log: Mock;

  beforeEach(() => {
    log = fridaTest.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    log.mockRestore();
  });

  it("should call the underlying console method", () => {
    logMessage("hello");
    expect(log).toHaveBeenCalledWith("hello");
  });
});
```

Restore a spy in `afterEach()`: `mockRestore()` at the end of a test isn't reached when an assertion before it fails, and the spy then stays in place for the tests after it.

In an `Interceptor` callback, record the values and not the arguments of the callback: `args`, `retval` and `this` are only valid until it returns. So write `onEnter: (args) => calls(args[0].readUtf8String())`, not `onEnter: calls`. The same is true for the Java objects that a replaced Java method receives: record `value.toString()` or a number.

`spyOn()` can't replace a method of a Java or Objective-C object and fails with an error that says so. Set its implementation instead, with a mock as the recorder:

```typescript
const UUID = Java.use("java.util.UUID");
const calls = fridaTest.fn();
UUID.fromString.implementation = function (text: string) {
  calls(text);
  return this.fromString(text);
};
```

## Resuming a Paused Target

`fridaTest.resume()` resumes a target that `frida-test --pause` (see [Running Tests](./cli.md)) spawned and kept paused, and resolves once it runs. It lets a test install hooks before any of the app's code runs, then start the app and check what the hooks saw:

```typescript
it("sees the first call to open()", async () => {
  const calls = fridaTest.fn();
  Interceptor.attach(Module.getGlobalExportByName("open"), { onEnter: (args) => calls(args[0].readUtf8String()) });
  await fridaTest.resume();
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(calls).toHaveBeenCalled();
});
```

When the target is already running (attached, spawned without `--pause`, or resumed by an earlier test), `fridaTest.resume()` resolves right away. Without `--pause`, nothing changes: the target is resumed as soon as the agent has loaded. The promise only resolves when `frida-test` runs the agent; an agent built with `frida-test-compile` and loaded by another host waits forever for the host's answer.
