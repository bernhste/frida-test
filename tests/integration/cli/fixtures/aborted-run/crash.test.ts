/// <reference types="../../../../../src/agent-runtime/globals.d.ts" />
describe("crash", () => {
  it("passes before the crash", () => {});

  it("kills the target", () => {
    const kill = new NativeFunction(Module.getGlobalExportByName("kill"), "int", ["int", "int"]);
    kill(Process.id, 9);
  });

  it("is not run after the crash", () => {});
});

export {};
