import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { Cancellable } from "frida";
import { StartLimit, startLimitFor } from "../../src/host/start-limit.js";

const never = () => new Promise<never>(() => {});

function setup(seconds: number) {
  const cancel = jest.fn();
  const interruption = new AbortController();
  const limit = new StartLimit(seconds, interruption.signal, () => ({ cancel }) as unknown as Cancellable);
  return { limit, cancel, interruption };
}

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

describe("startLimitFor", () => {
  it("is -t, but at least 60 seconds, and 0 stays without a limit", () => {
    expect([600, 60, 5, 0.5, 0].map(startLimitFor)).toEqual([600, 60, 60, 60, 0]);
  });
});

describe("StartLimit", () => {
  it("returns what the call returns, with a cancellable that stays untouched", async () => {
    const { limit, cancel } = setup(60);
    const call = jest.fn(async (_cancellable?: Cancellable) => "session");
    await expect(limit.run("Attaching", call)).resolves.toBe("session");
    expect(call.mock.calls).toEqual([[{ cancel }]]);
    await jest.advanceTimersByTimeAsync(120_000);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("passes the error of a failed call on", async () => {
    const { limit, cancel } = setup(60);
    await expect(limit.run("Attaching", () => Promise.reject(new Error("no such process")))).rejects.toThrow("no such process");
    expect(cancel).not.toHaveBeenCalled();
  });

  it("limits all steps of a start together, and cancels the pending one", async () => {
    const { limit, cancel } = setup(60);
    const slow = limit.run("Spawning", () => new Promise((resolve) => setTimeout(resolve, 50_000)));
    await jest.advanceTimersByTimeAsync(50_000);
    await slow;
    const stuck = limit.run("Attaching", never);
    const failure = expect(stuck).rejects.toThrow(/^Attaching took too long: the start of a run has 60 second\(s\)/);
    await jest.advanceTimersByTimeAsync(9_999);
    expect(cancel).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await failure;
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("has no limit with 0 seconds", async () => {
    const { limit } = setup(0);
    const slow = limit.run("Loading", () => new Promise((resolve) => setTimeout(() => resolve("done"), 10_000_000)));
    await jest.advanceTimersByTimeAsync(10_000_000);
    await expect(slow).resolves.toBe("done");
  });

  it("ends a pending call and starts no other one after an interruption", async () => {
    const { limit, cancel, interruption } = setup(60);
    const failure = expect(limit.run("Loading", never)).rejects.toThrow("Interrupted");
    interruption.abort(new Error("Interrupted"));
    await failure;
    expect(cancel).toHaveBeenCalledTimes(1);
    const next = jest.fn(never);
    await expect(limit.run("Attaching", next)).rejects.toThrow("Interrupted");
    expect(next).not.toHaveBeenCalled();
  });

  it("undoes what a call that was given up still did", async () => {
    const { limit, interruption } = setup(60);
    const undo = jest.fn(async (_pid: number) => {});
    const failure = expect(limit.run("Spawning", () => new Promise<number>((resolve) => setTimeout(() => resolve(42), 1000)), undo)).rejects.toThrow(
      "Interrupted",
    );
    interruption.abort(new Error("Interrupted"));
    await jest.advanceTimersByTimeAsync(1000);
    await failure;
    expect(undo).toHaveBeenCalledWith(42);
  });

  it("cancels a call only after it was undone, as cancelling can hide what the call did", async () => {
    const { limit, cancel, interruption } = setup(60);
    const undone = Promise.withResolvers<void>();
    const failure = expect(
      limit.run(
        "Spawning",
        async () => await new Promise<number>((resolve) => setTimeout(() => resolve(42), 1000)),
        () => undone.promise,
      ),
    ).rejects.toThrow("Interrupted");
    interruption.abort(new Error("Interrupted"));
    await jest.advanceTimersByTimeAsync(2000);
    expect(cancel).not.toHaveBeenCalled();
    undone.resolve();
    await failure;
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
