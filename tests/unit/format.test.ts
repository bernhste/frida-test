import { describe, expect, it } from "@jest/globals";
import { formatValue } from "../../src/agent-runtime/format.js";

describe("formatValue with values that fight back", () => {
  it("shows a getter that throws in place of its value", () => {
    const value = {
      ok: 1,
      get bad(): never {
        throw new Error("no access");
      },
    };
    expect(formatValue(value)).toBe("{\n  bad: [Threw: Error: no access],\n  ok: 1,\n}");
  });

  it("survives an error whose name and message getters throw", () => {
    const error = new Error("x");
    Object.defineProperty(error, "message", {
      get(): never {
        throw new Error("gotcha");
      },
    });
    expect(formatValue(error)).toBe("[Error: [Threw: Error: gotcha]]");
  });

  it("never throws, also for a revoked Proxy or one whose traps throw", () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    expect(formatValue(proxy)).toMatch(/^\[Unformattable: TypeError: /);
    const hostile = new Proxy(
      {},
      {
        ownKeys(): never {
          throw new Error("trap");
        },
      },
    );
    expect(formatValue(hostile)).toBe("[Unformattable: Error: trap]");
  });

  it("formats an object shared by many properties at most MAX_VALUES times in all", () => {
    let level: Record<string, unknown> = { leaf: 1 };
    for (let depth = 0; depth < 8; depth++) {
      const shared = level;
      level = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`, shared]));
    }
    const started = Date.now();
    const text = formatValue(level);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(text).toContain("…");
    expect(text.split("\n").length).toBeLessThan(10_000);
  });

  it("reads only the items it shows of long arrays, typed arrays, Maps and Sets", () => {
    let reads = 0;
    const array = new Proxy(
      Array.from({ length: 100_000 }, (_, i) => i),
      {
        get(target, key, receiver) {
          if (typeof key === "string" && /^\d+$/.test(key)) reads++;
          return Reflect.get(target, key, receiver);
        },
      },
    );
    expect(formatValue(array)).toMatch(/… 99900 more,\n\]$/);
    expect(reads).toBeLessThanOrEqual(100);
    expect(formatValue(new Uint8Array(1_000_000))).toMatch(/^Uint8Array \[0, 0, .*, … 999900 more\]$/);
    expect(formatValue(new Set(Array.from({ length: 1000 }, (_, i) => i)))).toMatch(/… 900 more,\n\}$/);
  });
});
