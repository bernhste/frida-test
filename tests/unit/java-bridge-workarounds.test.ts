import { describe, expect, it } from "@jest/globals";
import { propagateExceptionsOf } from "../../src/agent-runtime/javaBridgeWorkarounds.js";

class FakePointer {
  constructor(readonly value: number) {}
  equals(other: FakePointer): boolean {
    return other.value === this.value;
  }
}

class FakeNativeFunction {
  readonly args: unknown[];
  constructor(...args: unknown[]) {
    this.args = args;
  }
}

describe("propagateExceptionsOf", () => {
  const address = new FakePointer(0x1000);
  const Wrapped = propagateExceptionsOf(FakeNativeFunction, address as unknown as NativePointer);

  it("adds exceptions: propagate to a function that is created for the address without options", () => {
    const created = new Wrapped(new FakePointer(0x1000), "bool", ["pointer"]);
    expect(created.args.slice(1)).toEqual(["bool", ["pointer"], { exceptions: "propagate" }]);
    expect(created).toBeInstanceOf(FakeNativeFunction);
  });

  it("keeps the options that a function for the address is created with", () => {
    const options = { exceptions: "steal", scheduling: "exclusive" };
    expect(new Wrapped(new FakePointer(0x1000), "bool", ["pointer"], options).args[3]).toBe(options);
  });

  it("leaves the functions of other addresses as they are", () => {
    expect(new Wrapped(new FakePointer(0x2000), "bool", ["pointer"]).args).toHaveLength(3);
  });
});
