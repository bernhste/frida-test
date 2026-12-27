import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Interruption } from "../../src/host/interruption.js";

function setup() {
  let now = 0;
  const exitNow = jest.fn();
  const interruption = new Interruption(exitNow, () => now);
  return { interruption, exitNow, wait: (ms: number) => void (now += ms) };
}

beforeEach(() => {
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe("Interruption", () => {
  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)("aborts the run on %s with exit code %d", (name, exitCode) => {
    const { interruption, exitNow } = setup();
    expect(interruption.reason).toBeUndefined();
    interruption.onSignal(name);
    expect(interruption.signal.aborted).toBe(true);
    expect(interruption.reason).toMatchObject({ message: `Interrupted by ${name}`, exitCode });
    expect(exitNow).not.toHaveBeenCalled();
  });

  it("ends at once on a second signal, but not on the copy of the first one that npx sends", () => {
    const { interruption, exitNow, wait } = setup();
    interruption.onSignal("SIGINT");
    wait(20);
    interruption.onSignal("SIGINT");
    expect(exitNow).not.toHaveBeenCalled();
    wait(1000);
    interruption.onSignal("SIGTERM");
    expect(exitNow).toHaveBeenCalledWith(143);
  });

  it("lets Ctrl+C stop watch mode without an interruption, and SIGTERM interrupt it", () => {
    const stopWatching = jest.fn();
    const { interruption, exitNow, wait } = setup();
    interruption.stopWatching = stopWatching;
    interruption.onSignal("SIGINT");
    expect(stopWatching).toHaveBeenCalledTimes(1);
    expect(interruption.signal.aborted).toBe(false);
    wait(1000);
    interruption.onSignal("SIGINT");
    expect(exitNow).toHaveBeenCalledWith(130);

    const other = setup().interruption;
    other.stopWatching = stopWatching;
    other.onSignal("SIGTERM");
    expect(other.reason?.exitCode).toBe(143);
    expect(stopWatching).toHaveBeenCalledTimes(1);
  });

  it("aborts with exit code 1 when stdout can't be written, and reports it once", () => {
    const { interruption, exitNow } = setup();
    interruption.onOutputError(new Error("write EPIPE"));
    interruption.onOutputError(new Error("write EPIPE"));
    expect(interruption.reason).toMatchObject({ message: "Can't write to stdout: write EPIPE", exitCode: 1 });
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(exitNow).not.toHaveBeenCalled();
  });
});
