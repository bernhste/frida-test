import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("frida", () => {
  const manager = { addRemoteDevice: jest.fn(async (..._a: unknown[]) => "remote-added") };
  return {
    __esModule: true,
    default: {
      getUsbDevice: jest.fn(async () => "usb"),
      getLocalDevice: jest.fn(async () => "local"),
      getRemoteDevice: jest.fn(async () => "remote"),
      getDevice: jest.fn(async (id: string) => {
        if (id === "missing") throw new Error("Device not found");
        return `id:${id}`;
      }),
      getDeviceManager: jest.fn(() => manager),
    },
  };
});

const { resolveDevice } = require("../../src/host/device.js") as typeof import("../../src/host/device.js");
const frida = (jest.requireMock("frida") as { default: { getDevice: jest.Mock; getDeviceManager: () => { addRemoteDevice: jest.Mock } } }).default;
const manager = frida.getDeviceManager();

beforeEach(() => {
  jest.clearAllMocks();
});

describe("resolveDevice", () => {
  it("defaults to the local device", async () => {
    expect(await resolveDevice()).toBe("local");
  });

  it.each([
    ["usb", "usb"],
    ["local", "local"],
    ["remote", "remote"],
  ] as const)("resolves %s", async (selector, expected) => {
    expect(await resolveDevice(selector)).toBe(expected);
  });

  it("resolves by id", async () => {
    expect(await resolveDevice({ id: "abc" })).toBe("id:abc");
  });

  it("adds a remote device with network options", async () => {
    const sel = { host: "1.2.3.4:27042", token: "t", origin: "o", certificate: "c", keepaliveInterval: 5 };
    expect(await resolveDevice(sel)).toBe("remote-added");
    const options = { certificate: "c", origin: "o", token: "t", keepaliveInterval: 5 };
    expect(manager.addRemoteDevice).toHaveBeenCalledWith("1.2.3.4:27042", options, undefined);
  });

  it("fails like frida when a device id is unknown", async () => {
    await expect(resolveDevice({ id: "missing" })).rejects.toThrow("Device 'missing' not found");
  });

  it("applies --device-option values to the device", async () => {
    const device = { overrideOption: jest.fn() };
    frida.getDevice.mockResolvedValueOnce(device as never);
    expect(await resolveDevice({ id: "abc" }, { "control-endpoint": "localabstract:/x", debug: true })).toBe(device);
    expect(device.overrideOption).toHaveBeenCalledWith("control-endpoint", "localabstract:/x");
    expect(device.overrideOption).toHaveBeenCalledWith("debug", true);
  });
});
