import { describe, expect, it } from "@jest/globals";
import { fn, type AnyFn, type Mock } from "../../src/agent-runtime/mock.js";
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

  it("gives the original back to an accessor with a setter, its own or an inherited one", () => {
    class Api {
      private stored = (): number => 1;
      get m(): () => number {
        return this.stored;
      }
      set m(value: () => number) {
        this.stored = value;
      }
    }
    const inherited = new Api();
    const own = { stored: (): number => 1 } as unknown as Api;
    Object.defineProperty(own, "m", { ...Object.getOwnPropertyDescriptor(Api.prototype, "m") });
    for (const target of [inherited, own]) {
      const original = target.m;
      const descriptor = Object.getOwnPropertyDescriptor(target, "m");
      const spy = spyOn(target, "m").mockReturnValue(2);
      expect(target.m()).toBe(2);
      spy.mockRestore();
      expect(target.m).toBe(original);
      expect(Object.getOwnPropertyDescriptor(target, "m")).toEqual(descriptor);
    }
  });

  it("gives the original back to a Proxy that keeps its values elsewhere", () => {
    const original = (): number => 1;
    const values = new Map<PropertyKey, unknown>([["m", original]]);
    const target = new Proxy({} as { m: () => number }, {
      get: (_, key) => values.get(key),
      set: (_, key, value) => values.set(key, value) !== undefined,
    });
    const spy = spyOn(target, "m").mockReturnValue(2);
    expect(target.m()).toBe(2);
    spy.mockRestore();
    expect(target.m).toBe(original);
  });

  it("removes its replacement of an inherited method from the wrappers of the Frida bridges", () => {
    // As in frida-java-bridge, which describes every property it is asked for, e.g. $new.
    const original = (): number => 1;
    const wrapped = Object.create({
      get $new(): () => number {
        return original;
      },
    }) as { $new: () => number };
    const target = new Proxy(wrapped, {
      set: (object, key, value) => ((object as Record<PropertyKey, unknown>)[key] = value) === value,
      getOwnPropertyDescriptor: (object, key) =>
        Object.getOwnPropertyDescriptor(object, key) ?? { writable: false, configurable: true, enumerable: true },
    });
    const spy = spyOn(target, "$new").mockReturnValue(2);
    expect(target.$new()).toBe(2);
    spy.mockRestore();
    expect(target.$new).toBe(original);
    expect(Object.hasOwn(wrapped, "$new")).toBe(false);
  });

  it("fails for a method that the target keeps, as the wrappers of Java and Objective-C objects do", () => {
    // As in frida-java-bridge, which looks for a Java method before a property of the wrapper.
    const wrapped = {} as { getName: () => string };
    const target = new Proxy(wrapped, { get: (object, key) => (key === "getName" ? () => "real" : Reflect.get(object, key)) });
    expect(() => spyOn(target, "getName")).toThrow(/Cannot spy on getName: .*\.implementation/);
    expect(Object.hasOwn(wrapped, "getName")).toBe(false);
  });

  it("restores several spies on one method in any order", () => {
    const orders = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    for (const order of orders) {
      const original = (): number => 1;
      const target = { m: original };
      const spies = [spyOn(target, "m"), spyOn(target, "m"), spyOn(target, "m")];
      expect(target.m()).toBe(1);
      for (const index of order) spies[index]!.mockRestore();
      expect(target.m).toBe(original);
    }
  });

  it("restores the original as soon as the first of several spies is restored", () => {
    const original = (): number => 1;
    const target = { m: original };
    const first = spyOn(target, "m");
    spyOn(target, "m");
    first.mockRestore();
    expect(target.m).toBe(original);
  });
});

describe("mocks", () => {
  class Point {
    constructor(readonly x: number) {}
    double(): number {
      return this.x * 2;
    }
  }

  it("construct a class that is their implementation", () => {
    const Mocked = fn(Point as unknown as AnyFn);
    const point = new (Mocked as unknown as typeof Point)(2);
    expect(point).toBeInstanceOf(Point);
    expect(point.double()).toBe(4);
    expect(Mocked.mock.instances).toEqual([point]);
    expect(Mocked.mock.instances[0]).toBe(point);
    expect(Mocked.mock.contexts[0]).toBe(point);
    expect(Mocked.mock.results).toEqual([{ type: "return", value: point }]);
  });

  it("construct the original class behind a spy", () => {
    const api = { Point };
    const spy = spyOn(api, "Point");
    expect(new api.Point(3).double()).toBe(6);
    expect(spy.mock.calls).toEqual([[3]]);
    spy.mockRestore();
  });

  it("pass the new object to an implementation that is a function", () => {
    const Mocked = fn(function (this: { x: number }, x: number) {
      this.x = x;
    });
    const instance = new (Mocked as unknown as new (x: number) => { x: number })(5);
    expect(instance.x).toBe(5);
    expect(instance).toBeInstanceOf(Mocked);
    expect(Mocked.mock.instances[0]).toBe(instance);
  });

  it("keep the results of recursive calls in order after mockClear() too", () => {
    const mock: Mock = fn((n: number): unknown => (n === 0 ? 0 : [n, mock(n - 1)][0]));
    mock(2);
    mock.mockClear();
    mock(1);
    expect(mock.mock.results.map(({ value }) => value)).toEqual([1, 0]);
  });

  it("keep the results in the order of the calls when a call makes others", () => {
    const mock: Mock = fn((n: number): unknown => {
      if (n === 0) throw new Error("end");
      try {
        mock(n - 1);
      } catch {}
      return n;
    });
    mock(2);
    mock(1);
    expect(mock.mock.calls).toEqual([[2], [1], [0], [1], [0]]);
    expect(mock.mock.results.map(({ type, value }) => (type === "return" ? value : type))).toEqual([2, 1, "throw", 1, "throw"]);
  });
});
