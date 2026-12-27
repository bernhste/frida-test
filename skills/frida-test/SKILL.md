---
name: frida-test
description: Write, run and debug tests for Frida agent code with frida-test, a Jest-like framework whose tests run inside the target process (an Android or iOS app, or any other process Frida reaches). Use when a project has frida-test as a dependency or `*.test.ts` files run by `frida-test`, or when Frida code needs tests.
---

# Testing Frida Agents With frida-test

## What It Is

`frida-test` collects every `*.test.ts` file below the given directories, compiles them into one Frida agent, runs it in the target process and prints the results. The tests run **inside the target**, on Frida's JavaScript runtime and not on Node.js: they can use `Process`, `Module`, `Interceptor` and the rest of Frida's API, but no `node:*` module. `Java` and `ObjC` aren't globals: install and import them (`import Java from "frida-java-bridge"`, `import ObjC from "frida-objc-bridge"`).

It needs Node.js 24 or newer on the host and a target that Frida reaches (frida-server on the device, or Frida Gadget in the app).

```sh
npm install --save-dev frida-test @types/frida-gum @types/node
```

```json
{
  "compilerOptions": {
    "types": ["frida-test", "frida-gum", "node"]
  }
}
```

The `types` entry in `tsconfig.json` makes the globals (`describe`, `it`, `expect`, `fridaTest`, ...), Frida's API and `console` known. Don't import them, and don't import `@jest/globals`.

## Workflow

1. **Find the target.** Look for how the project already runs its tests (a script in `package.json`, the CI workflow) and use the same device and target options. If there is none, ask which device and app to use: don't guess an app identifier.
2. **Write the test** in a `*.test.ts` file next to the existing ones (see the skeleton and [writing tests](./references/writing-tests.md)).
3. **Run only what you work on**, with the short reporter: `npx frida-test -U -f <app> --reporter failures -g "<part of the test name>" ./tests` (see [running tests](./references/running-tests.md)).
4. **Read the failures** (see [results](./references/results.md)): the message, the diff, the stack frame in the test file, and what the test logged.
5. **Run all tests once at the end**, without `-g`, and check the exit code: `0` when every test passed, `1` when a test failed or the run itself failed.

## Skeleton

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

  it("finishes a slow native call", async () => {
    await someSlowNativeCall();
  }, 15_000);
});
```

## Rules

- **All files share one agent and one process.** State that one file leaves behind (hooks, patched memory, app state) is visible to the next. Undo it in `afterEach`/`afterAll` (`Interceptor.detachAll()`, `spy.mockRestore()`), or run with `--isolate`.
- **Never leave `.only` in a file.** It applies to all files of the run: every other test is skipped. To run some tests, use `-g <regex>`.
- **A test or hook has 5 seconds**, also when it blocks, unless `it()` gets a timeout in milliseconds as third argument. Don't raise it to hide a hang.
- **Don't block the agent's thread** (a synchronous endless loop, a native call that never returns): the run ends there and the tests after it are not run.
- **Await every promise**, also assertions: `await expect(promise).resolves...` and `.rejects...`. What fails in another promise that nobody awaits is lost, and the test passes.
- **Wait for callbacks.** An error that a callback throws fails the test that is running at that time. A callback that never runs fails nothing: record its calls with `fridaTest.fn()` and check them.
- **Call `describe()` and `it()` while the file loads**, not in a test or a timer. Later calls fail the run.
- **Every test file and `describe()` needs a test.** Use `describe.skip` for tests that the target can't run, not an `if` around them.
- **Use `Java.use()` directly in the tests**, without `Java.perform()` (see [writing tests](./references/writing-tests.md#java-code-on-android)).
- **Skip what the target doesn't have** instead of letting it fail, e.g. `const describeJava = Java.available ? describe : describe.skip;` with the imported `Java`.
- **A crash of the target is a failed test**, reported for the test that was running. Fix the cause, and use `--isolate` to keep the other files running meanwhile.
- **QuickJS and V8 differ** in error messages and stack formats. Don't assert on a whole stack, and run with `--runtime qjs` and `--runtime v8` if the agent must work on both.
- **A test file is code with the target's privileges.** Against the local device that is your user account: don't run test files you have not read there ([Security](https://github.com/bernhste/frida-test/blob/main/docs/security.md)).
- **Don't answer a failure by weakening the assertion or skipping the test** unless the user agrees: report what failed.

## Reference

| Read                                           | When                                                                        |
| ---------------------------------------------- | --------------------------------------------------------------------------- |
| [Writing tests](./references/writing-tests.md) | Hooks, skipping, the matchers, comparing Frida values, mocks and spies      |
| [Running tests](./references/running-tests.md) | Choosing the device and target, options, `--isolate`, `--pause`, watch mode |
| [Results](./references/results.md)             | Reporters, the JSON report, what a timeout, a crash and an aborted run mean |

The full documentation: [README](https://github.com/bernhste/frida-test/blob/main/README.md). Examples of every feature: the [`*.test.ts` files](https://github.com/bernhste/frida-test/tree/main/tests/integration/suites) with which frida-test tests itself.
