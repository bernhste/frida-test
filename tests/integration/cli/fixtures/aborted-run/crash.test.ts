/// <reference types="../../../../../src/agent-runtime/globals.d.ts" />
// Fixture for tests/integration/cli/aborted-run.mjs: a test that kills the target process. frida-test must report this test as
// crashed and the tests after it as not run.
describe("crash", () => {
  it("passes before the crash", () => {});

  it("kills the target", () => {
    const kill = new NativeFunction(Module.getGlobalExportByName("kill"), "int", ["int", "int"]);
    kill(Process.id, 9);
  });

  it("is not run after the crash", () => {});
});

export {};
