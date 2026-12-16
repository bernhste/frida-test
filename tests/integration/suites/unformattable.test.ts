/// <reference types="../../../src/agent-runtime/globals.d.ts" />
import { formatValue } from "../../../src/agent-runtime/format.js";

const errorOf = (assertion: () => void): Error => {
  try {
    assertion();
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the assertion to fail");
};

const makeValues = (): Record<string, () => object> => ({
  // QuickJS and V8 reject duplicate ownKeys with different errors.
  "a Proxy with duplicate ownKeys": () =>
    new Proxy(
      {},
      {
        ownKeys: () => ["a", "a"],
        getOwnPropertyDescriptor: () => ({ value: 1, enumerable: true, configurable: true }),
      },
    ),
  "a revoked Proxy": () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    return proxy;
  },
  "an object with a getter that throws": () => ({
    get bad(): never {
      throw new Error("getter");
    },
  }),
});

describe("Values that cannot be formatted", () => {
  for (const [name, make] of Object.entries(makeValues())) {
    describe(name, () => {
      it("passes assertions that hold", () => {
        const value = make();
        expect(value).not.toBeNull();
        expect(value).toBeTruthy();
        expect(value).toBeDefined();
        expect(value).toBe(value);
        expect(value).not.toBe({});
      });

      it("fails assertions that do not hold with an AssertionError", () => {
        const value = make();
        const toBeNull = errorOf(() => expect(value).toBeNull());
        expect(toBeNull.name).toBe("AssertionError");
        expect(toBeNull.message).toMatch(/ to be null$/);
        const toEqual = errorOf(() => expect(value).toEqual({}));
        expect(toEqual.name).toBe("AssertionError");
        expect(toEqual.message).toMatch(/toEqual|to equal/);
      });

      it("is formatted as a string without throwing", () => {
        expect(typeof formatValue(make())).toBe("string");
        expect(typeof formatValue({ nested: [make()] })).toBe("string");
      });
    });
  }
});

export {};
