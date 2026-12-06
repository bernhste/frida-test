# Mocking

[← Back to README](../README.md)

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

## Resuming a Paused Target

`fridaTest.resume()` resumes a target that `frida-test --pause` (see [Running Tests](./cli.md)) spawned and kept paused, and resolves once it runs. It lets a test install hooks before any of the app's code runs, then start the app and check what the hooks saw:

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
