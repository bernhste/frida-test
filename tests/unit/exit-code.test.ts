import { describe, expect, it } from "@jest/globals";
import { exitCodeFor } from "../../src/host/exit-code.js";

describe("exitCodeFor", () => {
  it("returns 0 when every test passed", () => {
    expect(exitCodeFor({ failed: 0 })).toBe(0);
  });

  it("returns 0 when there are 0 tests", () => {
    expect(exitCodeFor({ failed: 0 })).toBe(0);
  });

  it("returns 1 when at least one test failed", () => {
    expect(exitCodeFor({ failed: 1 })).toBe(1);
  });

  it("returns 1 for an aborted run without a failed test", () => {
    expect(exitCodeFor({ failed: 0, aborted: { reason: "crashed", message: "gone" } })).toBe(1);
  });

  it("returns 1 when multiple tests failed", () => {
    expect(exitCodeFor({ failed: 3 })).toBe(1);
  });
});
