import { describe, expect, it, jest } from "@jest/globals";
import type { Device } from "frida";
import type { StartGuard } from "../../src/host/start-limit.js";
import { resolveTarget } from "../../src/host/target.js";

function makeDevice(overrides: Record<string, unknown> = {}): Device {
  return {
    spawn: jest.fn(async () => 111),
    getFrontmostApplication: jest.fn(async () => ({ pid: 222 })),
    enumerateProcesses: jest.fn(async () => []),
    enumerateApplications: jest.fn(async () => []),
    ...overrides,
  } as unknown as Device;
}

const procs =
  (...list: Array<[string, number]>) =>
  async () =>
    list.map(([name, pid]) => ({ name, pid }));

describe("resolveTarget", () => {
  it("spawns a file", async () => {
    const device = makeDevice();
    expect(await resolveTarget(device, { file: " /bin/app " })).toEqual({ pid: 111, wasSpawned: true });
    expect(device.spawn).toHaveBeenCalledWith("/bin/app", undefined, undefined);
  });

  it("spawns with frida's spawn options (--stdio, --env, --aux)", async () => {
    const device = makeDevice();
    await resolveTarget(device, { file: "/bin/app" }, { stdio: "pipe", env: { A: "1" }, aux: { uid: 42 } });
    expect(device.spawn).toHaveBeenCalledWith("/bin/app", { stdio: "pipe" as never, env: { A: "1" }, uid: 42 }, undefined);
  });

  it("kills or releases a program whose spawn was given up", async () => {
    const kill = jest.fn(async (_pid: number) => {});
    const release = jest.fn(async (_pid: number) => {});
    const givenUp: StartGuard = {
      run: async (_step, start, undo) => {
        await undo?.(await start());
        throw new Error("Interrupted");
      },
    };
    await expect(resolveTarget(makeDevice({ kill }), { file: "/bin/app" }, {}, givenUp)).rejects.toThrow("Interrupted");
    expect(kill).toHaveBeenCalledWith(111);
    await expect(resolveTarget(makeDevice({ kill }), { file: "/bin/app" }, {}, givenUp, release)).rejects.toThrow("Interrupted");
    expect(release).toHaveBeenCalledWith(111);
    expect(kill).toHaveBeenCalledTimes(1);
  });

  it("rejects an empty file", async () => {
    await expect(resolveTarget(makeDevice(), { file: "  " })).rejects.toThrow(/must not be empty/);
  });

  it("attaches by pid without spawning", async () => {
    expect(await resolveTarget(makeDevice(), { pid: 7 })).toEqual({ pid: 7, wasSpawned: false });
  });

  it("attaches to the frontmost app", async () => {
    expect(await resolveTarget(makeDevice(), { frontmost: true })).toEqual({ pid: 222, wasSpawned: false });
  });

  it("errors when there is no frontmost app", async () => {
    const device = makeDevice({ getFrontmostApplication: async () => null });
    await expect(resolveTarget(device, { frontmost: true })).rejects.toThrow(/No frontmost application on/);
  });

  describe("by name", () => {
    it("uses frida's getProcess (a case-insensitive glob that fails when ambiguous)", async () => {
      const getProcess = jest.fn(async (_name: string, _options?: unknown, _cancellable?: unknown) => ({ name: "Chrome", pid: 2 }));
      expect(await resolveTarget(makeDevice({ getProcess }), { name: " chrome " })).toEqual({ pid: 2, wasSpawned: false });
      expect(getProcess).toHaveBeenCalledWith("chrome", undefined, undefined);
    });

    it("passes frida's errors on", async () => {
      const getProcess = async () => {
        throw new Error("Ambiguous name; it matches: fooA (pid: 1), fooB (pid: 2)");
      };
      await expect(resolveTarget(makeDevice({ getProcess }), { name: "foo*" })).rejects.toThrow(/Ambiguous name/);
    });

    it("rejects an empty name", async () => {
      await expect(resolveTarget(makeDevice(), { name: " " })).rejects.toThrow(/must not be empty/);
    });
  });

  describe("by identifier", () => {
    it("returns the pid of a running app", async () => {
      const device = makeDevice({
        enumerateApplications: async () => [
          { identifier: "com.a", pid: 0 },
          { identifier: "com.b", pid: 55 },
        ],
      });
      expect(await resolveTarget(device, { identifier: " com.b " })).toEqual({ pid: 55, wasSpawned: false });
    });

    it("matches case-insensitively, as frida does", async () => {
      const device = makeDevice({ enumerateApplications: async () => [{ identifier: "com.Example.App", pid: 55 }] });
      expect(await resolveTarget(device, { identifier: "com.example.app" })).toEqual({ pid: 55, wasSpawned: false });
    });

    it("errors when the identifier is ambiguous", async () => {
      const device = makeDevice({
        enumerateApplications: async () => [
          { identifier: "com.a", pid: 1 },
          { identifier: "com.A", pid: 2 },
        ],
      });
      await expect(resolveTarget(device, { identifier: "com.a" })).rejects.toThrow(
        "Ambiguous identifier; it matches: com.a (pid: 1), com.A (pid: 2)",
      );
    });

    it("errors when the app is unknown or not running", async () => {
      const device = makeDevice({ enumerateApplications: async () => [{ identifier: "com.a", pid: 0 }] });
      await expect(resolveTarget(device, { identifier: "com.a" })).rejects.toThrow("Unable to find process with identifier 'com.a'");
      await expect(resolveTarget(device, { identifier: "com.x" })).rejects.toThrow("Unable to find process with identifier 'com.x'");
    });

    it("rejects an empty identifier", async () => {
      await expect(resolveTarget(makeDevice(), { identifier: "" })).rejects.toThrow(/must not be empty/);
    });
  });
});
