import type { Cancellable, Device } from "frida";
import frida from "frida";
import { UNLIMITED_START, type StartGuard } from "./start-limit.js";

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

export async function resolveDevice(
  selector: DeviceSelector = "local",
  options: DeviceOptions = {},
  start: StartGuard = UNLIMITED_START,
): Promise<Device> {
  const device = await start.run("Connecting to the device", (cancellable) => findDevice(selector, cancellable));
  for (const [name, value] of Object.entries(options)) {
    device.overrideOption(name, value);
  }
  return device;
}

async function findDevice(selector: DeviceSelector, cancellable?: Cancellable): Promise<Device> {
  if (selector === "usb") return frida.getUsbDevice(undefined, cancellable);
  if (selector === "local") return frida.getLocalDevice(cancellable);
  if (selector === "remote") return frida.getRemoteDevice(cancellable);
  if ("id" in selector) {
    try {
      return await frida.getDevice(selector.id, undefined, cancellable);
    } catch {
      throw new Error(`Device '${selector.id}' not found`);
    }
  }

  const manager = frida.getDeviceManager();
  // Strip undefined fields: frida's native binding rejects `{ certificate: undefined }` with "expected a string".
  const { host, ...options } = selector;
  const defined = Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
  return manager.addRemoteDevice(host, defined, cancellable);
}
