import { createMockFunction, type AnyFn, type Mock } from "./mock.js";

const assert = (condition: boolean, message: string): void => {
  if (!condition) throw new Error(message);
};

// The spies on each method that aren't restored yet, the first one first.
const activeSpies = new WeakMap<object, Map<PropertyKey, Mock[]>>();

function activeSpiesOn(target: object, key: PropertyKey): Mock[] {
  let byKey = activeSpies.get(target);
  if (byKey === undefined) activeSpies.set(target, (byKey = new Map()));
  let spies = byKey.get(key);
  if (spies === undefined) byKey.set(key, (spies = []));
  return spies;
}

// The Proxies of the Frida bridges describe a property that the object doesn't have as one without a value.
function ownDescriptor(target: object, key: PropertyKey): PropertyDescriptor | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  return descriptor !== undefined && "value" in descriptor && descriptor.value === undefined ? undefined : descriptor;
}

export function spyOn<T extends object, K extends keyof T>(target: T, key: K): Mock {
  const original = target[key];
  assert(typeof original === "function", `${String(key)} is not a function`);

  const descriptor = ownDescriptor(target, key);
  const mock = createMockFunction(original as unknown as AnyFn, String(key));
  let storedElsewhere = false;
  let restored = false;

  mock.mockRestore = (): void => {
    if (restored) return;
    restored = true;
    mock.mockReset();
    const spies = activeSpiesOn(target, key);
    const index = spies.indexOf(mock);
    // An earlier spy was restored before this one, which put back what was there before both.
    if (index === -1) return;
    spies.splice(index);
    if (descriptor) {
      Object.defineProperty(target, key, descriptor);
    } else {
      Reflect.deleteProperty(target, key);
    }
    if (storedElsewhere && target[key] !== original) target[key] = original;
  };

  // Assign first for Frida bridge Proxies; fall back to defineProperty for read-only or setter-backed properties.
  try {
    target[key] = mock as unknown as T[K];
    // A setter or a Proxy can keep the value in a place that only another assignment reaches.
    storedElsewhere = ownDescriptor(target, key)?.value !== mock;
  } catch {}
  if (target[key] !== (mock as unknown)) {
    if (descriptor !== undefined && !descriptor.configurable) {
      throw new Error(`Cannot spy on ${String(key)}: it is a non-configurable property`);
    }
    Object.defineProperty(target, key, { value: mock, writable: true, configurable: true, enumerable: descriptor?.enumerable ?? true });
    // The wrappers of the Frida bridges look for a method of the Java or Objective-C object first, so the mock would never be called.
    if (target[key] !== (mock as unknown)) {
      Reflect.deleteProperty(target, key);
      throw new Error(
        `Cannot spy on ${String(key)}: the object keeps its own method. Replace a Java or Objective-C method through its .implementation`,
      );
    }
  }
  activeSpiesOn(target, key).push(mock);
  return mock;
}
