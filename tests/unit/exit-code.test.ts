import { describe, expect, it } from "@jest/globals";
import { exitCodeFor } from "../../src/host/exit-code.js";

describe("exitCodeFor", () => {
  it("returns 0 when every test passed", () => {
    expect(exitCodeFor({ total: 2, failed: 0 })).toBe(0);
  });

  it("returns 1 when there are 0 tests, not even skipped ones", () => {
    expect(exitCodeFor({ total: 0, failed: 0 })).toBe(1);
  });

  it("returns 1 when at least one test failed", () => {
    expect(exitCodeFor({ total: 2, failed: 1 })).toBe(1);
  });

  it("returns 1 for an aborted run without a failed test", () => {
    expect(exitCodeFor({ total: 1, failed: 0, aborted: { reason: "crashed", message: "gone" } })).toBe(1);
  });

  it("returns 1 when multiple tests failed", () => {
    expect(exitCodeFor({ total: 3, failed: 3 })).toBe(1);
  });
});
