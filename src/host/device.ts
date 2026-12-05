import type { Device } from "frida";
import frida from "frida";

export type DeviceSelector =
  | "usb"
  | "local"
  | "remote"
  | { id: string }
  | {
      host: string;
      certificate?: string;
      origin?: string;
      token?: string;
      keepaliveInterval?: number;
    };

/** A backend-specific device option (`--device-option`), applied with `Device.overrideOption()`. */
export type DeviceOptions = Record<string, string | boolean | number>;

/** Resolves the device of `selector`, as frida's CLI does, and applies `options` to it. */
export async function resolveDevice(selector: DeviceSelector = "local", options: DeviceOptions = {}): Promise<Device> {
  const device = await findDevice(selector);
  for (const [name, value] of Object.entries(options)) {
    device.overrideOption(name, value);
  }
  return device;
}

async function findDevice(selector: DeviceSelector): Promise<Device> {
  if (selector === "usb") return frida.getUsbDevice();
  if (selector === "local") return frida.getLocalDevice();
  if (selector === "remote") return frida.getRemoteDevice();
  if ("id" in selector) {
    try {
      return await frida.getDevice(selector.id);
    } catch {
      throw new Error(`Device '${selector.id}' not found`);
    }
  }

  // Pass network parameters to addRemoteDevice
  const manager = frida.getDeviceManager();
  // Only the options that are set: the binding rejects an undefined value ("expected a string").
  const { host, ...options } = selector;
  const defined = Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
  return manager.addRemoteDevice(host, defined);
}
