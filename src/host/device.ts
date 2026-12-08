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

export type DeviceOptions = Record<string, string | boolean | number>;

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

  const manager = frida.getDeviceManager();
  // Strip undefined fields: frida's native binding rejects `{ certificate: undefined }` with "expected a string".
  const { host, ...options } = selector;
  const defined = Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
  return manager.addRemoteDevice(host, defined);
}
