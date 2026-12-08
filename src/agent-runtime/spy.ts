import { createMockFunction, type AnyFn, type Mock } from "./mock.js";

const assert = (condition: boolean, message: string): void => {
  if (!condition) throw new Error(message);
};

export function spyOn<T extends object, K extends keyof T>(target: T, key: K): Mock {
  const original = target[key];
  assert(typeof original === "function", `${String(key)} is not a function`);

  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  const mock = createMockFunction(original as unknown as AnyFn, String(key));
  let restored = false;

  mock.mockRestore = (): void => {
    if (restored) return;
    restored = true;
    mock.mockReset();
    if (descriptor) {
      Object.defineProperty(target, key, descriptor);
    } else {
      Reflect.deleteProperty(target, key);
    }
  };

  // Assign first for Frida bridge Proxies; fall back to defineProperty for read-only or setter-backed properties.
  try {
    target[key] = mock as unknown as T[K];
  } catch {}
  if (target[key] !== (mock as unknown)) {
    if (descriptor !== undefined && !descriptor.configurable) {
      throw new Error(`Cannot spy on ${String(key)}: it is a non-configurable property`);
    }
    Object.defineProperty(target, key, { value: mock, writable: true, configurable: true, enumerable: descriptor?.enumerable ?? true });
  }
  return mock;
}
