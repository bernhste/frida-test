/// <reference types="../../../../../src/agent-runtime/globals.d.ts" />
describe("late crash", () => {
  it("passes before the target ends", () => {
    // send() serializes the messages of the agent, so this runs once every result was sent, and outside of a test.
    Object.defineProperty(Object.prototype, "toJSON", {
      value(this: { type?: unknown }) {
        if (this.type === "run-finished") {
          // Frida delivers the results from another thread.
          Thread.sleep(0.2);
          new NativeFunction(Module.getGlobalExportByName("kill"), "int", ["int", "int"])(Process.id, 9);
        }
        return this;
      },
    });
  });
});

export {};
