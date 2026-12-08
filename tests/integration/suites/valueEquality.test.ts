/// <reference types="../../../src/agent-runtime/globals.d.ts" />
// Deep equality of values without own enumerable keys (Frida's NativePointer, Int64 and UInt64, binary data, errors):
// they must be compared by value, not as empty objects, by every matcher that compares deeply.

const bytes = (...values: number[]): ArrayBuffer => new Uint8Array(values).buffer;

describe("Value equality", () => {
  describe("toEqual", () => {
    it("should compare NativePointers by address", () => {
      expect(ptr(1)).toEqual(ptr(1));
      expect(ptr("0x1234")).toEqual(ptr(0x1234));
      expect(() => expect(ptr(1)).toEqual(ptr(2))).toThrow();
      expect(ptr(1)).not.toEqual(ptr(2));
      expect(() => expect(ptr(1)).not.toEqual(ptr(1))).toThrow();
    });
    it("should compare Int64s by value", () => {
      expect(int64(-5)).toEqual(int64("-5"));
      expect(() => expect(int64(1)).toEqual(int64(2))).toThrow();
      expect(int64(1)).not.toEqual(int64(2));
      expect(() => expect(int64(1)).not.toEqual(int64(1))).toThrow();
    });
    it("should compare UInt64s by value", () => {
      expect(uint64("18446744073709551615")).toEqual(uint64("0xffffffffffffffff"));
      expect(() => expect(uint64(1)).toEqual(uint64(2))).toThrow();
      expect(uint64(1)).not.toEqual(uint64(2));
    });
    it("should not consider values of different types equal", () => {
      expect(ptr(1) as unknown).not.toEqual(int64(1));
      expect(int64(1) as unknown).not.toEqual(uint64(1));
      expect(uint64(1) as unknown).not.toEqual(ptr(1));
      expect(ptr(1) as unknown).not.toEqual({});
      expect({} as unknown).not.toEqual(ptr(1));
      expect(int64(1) as unknown).not.toEqual(1);
    });
    it("should compare them nested inside objects and arrays", () => {
      expect({ base: ptr(0x1000), size: uint64(16), list: [int64(-1)] }).toEqual({ base: ptr(0x1000), size: uint64(16), list: [int64(-1)] });
      expect({ base: ptr(0x1000) }).not.toEqual({ base: ptr(0x2000) });
      expect([ptr(1), ptr(2)]).not.toEqual([ptr(1), ptr(3)]);
      expect({ list: [int64(1)] }).not.toEqual({ list: [int64(2)] });
      expect(new Map([["k", ptr(1)]])).not.toEqual(new Map([["k", ptr(2)]]));
      expect(new Set([ptr(1)])).not.toEqual(new Set([ptr(2)]));
    });
    it("should compare ArrayBuffers by their bytes", () => {
      expect(bytes(1, 2)).toEqual(bytes(1, 2));
      expect(bytes(1, 2)).not.toEqual(bytes(1, 3));
      expect(bytes(1, 2)).not.toEqual(bytes(1, 2, 3));
      expect({ data: [bytes(1)] }).not.toEqual({ data: [bytes(2)] });
      expect(() => expect(bytes(1)).toEqual(bytes(2))).toThrow();
    });
    it("should compare DataViews by their bytes", () => {
      expect(new DataView(bytes(1, 2))).toEqual(new DataView(bytes(1, 2)));
      expect(new DataView(bytes(1, 2))).not.toEqual(new DataView(bytes(1, 3)));
      expect(new DataView(bytes(0, 1, 2), 1)).toEqual(new DataView(bytes(1, 2)));
    });
    it("should compare errors by name and message", () => {
      expect(new Error("a")).toEqual(new Error("a"));
      expect(new Error("a")).not.toEqual(new Error("b"));
      expect(new TypeError("a") as Error).not.toEqual(new RangeError("a"));
      expect(Object.assign(new Error("a"), { code: 1 })).not.toEqual(Object.assign(new Error("a"), { code: 2 }));
      expect(new Error("a") as object).not.toEqual({});
    });
    it("should still match an error's own properties with toMatchObject", () => {
      expect(Object.assign(new Error("a"), { code: "EACCES" })).toMatchObject({ code: "EACCES" });
      expect({ error: new Error("a") }).toMatchObject({ error: new Error("a") });
      expect({ error: new Error("a") }).not.toMatchObject({ error: new Error("b") });
    });
  });

  describe("Frida's data objects", () => {
    // QuickJS exposes the fields of Module and DebugSymbol as getters on their prototype, V8 as own properties: both
    // must compare (and print) them alike. Two modules of the platform's C library: getpid is in the first.
    const [libcName, otherName] = Process.platform === "darwin" ? ["libsystem_kernel.dylib", "libsystem_c.dylib"] : ["libc.so", "libm.so"];
    const escape = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const libc = () => Process.getModuleByName(libcName);
    const other = () => Process.getModuleByName(otherName);
    const symbolOf = (name: string) => DebugSymbol.fromAddress(libc().getExportByName(name));

    it("should compare Modules by their fields", () => {
      expect(libc()).toEqual(libc());
      expect(libc()).not.toEqual(other());
      expect(() => expect(libc()).toEqual(other())).toThrow();
      expect({ list: [libc()] }).not.toEqual({ list: [other()] });
      expect(libc()).toMatchObject({ name: libcName, base: libc().base });
      expect(libc()).not.toMatchObject({ name: otherName });
      expect([libc()]).toContainEqual(libc());
    });
    it("should compare DebugSymbols by their fields", () => {
      expect(symbolOf("getpid")).toEqual(symbolOf("getpid"));
      expect(symbolOf("getpid")).not.toEqual(symbolOf("getppid"));
      expect(symbolOf("getpid")).toMatchObject({ moduleName: libcName });
    });
    it("should not consider a Module equal to a DebugSymbol", () => {
      expect(libc() as unknown).not.toEqual(symbolOf("getpid"));
    });
    it("should print their fields in the diff of a failed comparison", () => {
      try {
        expect(libc()).toEqual(other());
      } catch (error) {
        const { expected, actual } = error as { expected?: string; actual?: string };
        expect(actual).toMatch(
          new RegExp(
            `^Module \\{\\n {2}base: ptr\\("0x[0-9a-f]+"\\),\\n {2}name: "${escape(libcName)}",\\n {2}path: ".*${escape(libcName)}",\\n {2}size: \\d+,`,
          ),
        );
        expect(expected).toMatch(new RegExp(`name: "${escape(otherName)}"`));
        return;
      }
      throw new Error("expected the assertion to fail");
    });
  });

  describe("ObjC objects", () => {
    // frida-objc-bridge can't run on Android: this stands in for an ObjC.Object, a Proxy with the same shape (its
    // `handle`, `$kind` and `$className`, and `equals()` comparing handles), and every method as an own key.
    const objcObject = (address: number, className = "NSString") => ({
      handle: ptr(address),
      $kind: "instance",
      $className: className,
      equals(other: { handle: NativePointer }) {
        return this.handle.equals(other.handle);
      },
      description: () => `object ${address}`,
    });

    it("should compare them by the object they refer to", () => {
      expect(objcObject(0x1000)).toEqual(objcObject(0x1000));
      expect(objcObject(0x1000)).not.toEqual(objcObject(0x2000));
      expect({ value: objcObject(0x1000) }).not.toEqual({ value: objcObject(0x2000) });
      expect(objcObject(0x1000) as unknown).not.toEqual(ptr(0x1000));
      expect([objcObject(0x1000)]).toContainEqual(objcObject(0x1000));
    });
  });

  describe("toMatchObject", () => {
    it("should compare Frida values and binary data by value", () => {
      expect({ base: ptr(1), size: uint64(2), extra: 3 }).toMatchObject({ base: ptr(1), size: uint64(2) });
      expect({ base: ptr(1) }).not.toMatchObject({ base: ptr(2) });
      expect({ value: int64(1) }).not.toMatchObject({ value: int64(2) });
      expect({ value: int64(1) }).not.toMatchObject({ value: uint64(1) });
      expect({ list: [ptr(1)] }).not.toMatchObject({ list: [ptr(2)] });
      expect({ data: bytes(1) }).toMatchObject({ data: bytes(1) });
      expect({ data: bytes(1) }).not.toMatchObject({ data: bytes(2) });
      expect(() => expect({ base: ptr(1) }).toMatchObject({ base: ptr(2) })).toThrow();
    });
  });

  describe("toContainEqual", () => {
    it("should compare Frida values and binary data by value", () => {
      expect([ptr(1), ptr(2)]).toContainEqual(ptr(2));
      expect([ptr(1), ptr(2)]).not.toContainEqual(ptr(3));
      expect([{ value: int64(1) }]).not.toContainEqual({ value: int64(2) });
      expect(new Set([uint64(1)])).not.toContainEqual(uint64(2));
      expect([bytes(1)]).not.toContainEqual(bytes(2));
      expect(() => expect([ptr(1)]).toContainEqual(ptr(2))).toThrow();
    });
  });

  describe("toHaveProperty", () => {
    it("should compare a Frida value by value", () => {
      expect({ base: ptr(1) }).toHaveProperty("base", ptr(1));
      expect({ base: ptr(1) }).not.toHaveProperty("base", ptr(2));
    });
  });

  describe("mock matchers", () => {
    it("should compare the arguments by value", () => {
      const mock = fn();
      mock(ptr(2), { size: uint64(8) });
      mock(int64(3));
      expect(mock).toHaveBeenCalledWith(ptr(2), { size: uint64(8) });
      expect(mock).not.toHaveBeenCalledWith(ptr(1), { size: uint64(8) });
      expect(mock).not.toHaveBeenCalledWith(ptr(2), { size: uint64(9) });
      expect(() => expect(mock).toHaveBeenCalledWith(ptr(1), { size: uint64(8) })).toThrow();
      expect(mock).toHaveBeenLastCalledWith(int64(3));
      expect(mock).not.toHaveBeenLastCalledWith(int64(4));
      expect(mock).toHaveBeenNthCalledWith(1, ptr(2), { size: uint64(8) });
      expect(mock).not.toHaveBeenNthCalledWith(1, ptr(3), { size: uint64(8) });
    });
  });
});

export {};
