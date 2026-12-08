import { describe, expect, it } from "@jest/globals";
import { spyOn } from "../../src/agent-runtime/spy.js";

describe("spyOn", () => {
  it("replaces a read-only method, and restores it", () => {
    const original = (): number => 1;
    const target = {} as { m: () => number };
    Object.defineProperty(target, "m", { value: original, writable: false, configurable: true, enumerable: false });
    const spy = spyOn(target, "m").mockReturnValue(2);
    expect(target.m()).toBe(2);
    spy.mockRestore();
    expect(target.m).toBe(original);
    expect(Object.getOwnPropertyDescriptor(target, "m")).toMatchObject({ writable: false, enumerable: false });
  });

  it("replaces a method that an accessor without a setter gives, and restores the accessor", () => {
    const original = (): number => 1;
    const target = {
      get m(): () => number {
        return original;
      },
    };
    const spy = spyOn(target, "m").mockReturnValue(2);
    expect(target.m()).toBe(2);
    spy.mockRestore();
    expect(typeof Object.getOwnPropertyDescriptor(target, "m")?.get).toBe("function");
  });

  it("replaces an inherited read-only method on the object itself, and removes it again", () => {
    const proto = {};
    Object.defineProperty(proto, "m", { value: (): number => 1, writable: false });
    const target = Object.create(proto) as { m: () => number };
    const spy = spyOn(target, "m").mockReturnValue(2);
    expect(target.m()).toBe(2);
    spy.mockRestore();
    expect(Object.hasOwn(target, "m")).toBe(false);
    expect(target.m()).toBe(1);
  });

  it("says so for a non-configurable, read-only method", () => {
    const target = Object.freeze({ m: (): number => 1 });
    expect(() => spyOn(target, "m")).toThrow(/Cannot spy on m: it is a non-configurable property/);
  });
});
