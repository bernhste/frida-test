/// <reference types="frida-gum" />

// Numbered workarounds for upstream frida-java-bridge issues on Android ART.
// The agent runtime doesn't import the bridge (a test file brings its own), so a workaround changes what the bridge
// calls, not the bridge.
//   - Issue 1: Crash after a thread suspension while the JVMTI plugin loads on arm64

const ENSURE_PLUGIN_LOADED_SYMBOL = "_ZN3art7Runtime18EnsurePluginLoadedEPKcPNSt3__112basic_stringIcNS3_11char_traitsIcEENS3_9allocatorIcEEEE";

type NativeFunctionArgs = [address: NativePointer, ...rest: unknown[]];

// Issue 1 (frida-java-bridge `lib/android.js`: `tryGetEnvJvmti()`):
//   Symptom: On arm64, the first `Java.use()` or `Java.perform()` in a target that was just spawned throws
//     `Error: access violation accessing 0x0`, and the target can crash or block later.
//   Root cause: On arm64, ART suspends a thread by making compiled Java code read address 0 (`ldr x21, [x21]`), and its
//     signal handler expects that `SIGSEGV`. `tryGetEnvJvmti()` calls `Runtime::EnsurePluginLoaded()`, which runs Java
//     code, through a `NativeFunction` without `exceptions: "propagate"`. Frida steals the signal and unwinds the call.
//   Workaround: a `NativeFunction` that is created for `EnsurePluginLoaded()` without options gets `exceptions: "propagate"`.
//   Upstream PR: https://github.com/frida-packages/frida-java-bridge/pull/427 passes these options in `tryGetEnvJvmti()`.
//   Also in frooky, as its Issue 9: https://github.com/bernhste/frooky/blob/main/frooky/agent/src/android/javaBridgeWorkarounds.ts
export function propagateExceptionsOf<T extends Function>(nativeFunction: T, address: NativePointer): T {
  return new Proxy(nativeFunction, {
    construct: (target, args: NativeFunctionArgs, newTarget) =>
      Reflect.construct(target, args.length === 3 && address.equals(args[0]) ? [...args, { exceptions: "propagate" }] : args, newTarget),
  });
}

function findEnsurePluginLoaded(): NativePointer | null {
  // The module the bridge picks in `_getApi()`.
  const art = Process.enumerateModules().find((module) => module.name === "libart.so" && !module.path.includes("/system/fake-libs"));
  return art?.findExportByName(ENSURE_PLUGIN_LOADED_SYMBOL) ?? art?.findSymbolByName(ENSURE_PLUGIN_LOADED_SYMBOL) ?? null;
}

// Looked up on globalThis so unit tests can import this module on Node without Gum globals.
const gum = globalThis as { Process?: typeof Process; NativeFunction?: typeof NativeFunction };
if (gum.Process?.platform === "linux" && gum.NativeFunction !== undefined) {
  const ensurePluginLoaded = findEnsurePluginLoaded();
  if (ensurePluginLoaded !== null) gum.NativeFunction = propagateExceptionsOf(gum.NativeFunction, ensurePluginLoaded);
}
