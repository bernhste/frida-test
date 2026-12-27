import type { SessionOptions } from "frida";
import { parseArgs } from "node:util";
import type { BundleAgentOptions } from "./bundler.js";
import type { DeviceOptions, DeviceSelector } from "./device.js";
import type { AgentRuntime, TestRunnerOptions } from "./runner.js";
import type { SpawnSettings, TargetDef } from "./target.js";

export class CliError extends Error {}

const REPORTERS = ["pretty", "ndjson", "failures"] as const;

export type Reporter = (typeof REPORTERS)[number];

function fail(message: string): never {
  throw new CliError(message);
}

// Node's setTimeout overflows past 2^31 - 1 ms and fires immediately.
export const MAX_TIMER_SECONDS = Math.floor((2 ** 31 - 1) / 1000);

// Rejects "", whitespace, scientific notation, and binary/octal prefixes that Number() accepts.
function parseInteger(value: string, { hex = false }: { hex?: boolean } = {}): number | undefined {
  let n: number;
  if (/^[+-]?\d+$/.test(value)) n = Number(value);
  else if (hex && /^0x[0-9a-f]+$/i.test(value)) n = Number.parseInt(value.slice(2), 16);
  else return undefined;
  return Number.isSafeInteger(n) ? n : undefined;
}

export interface CliOptions {
  help: boolean;
  version: boolean;
  verbose: boolean;
  srcPaths: string[];
  device: DeviceSelector;
  deviceOptions: DeviceOptions;
  target: TargetDef;
  spawn: SpawnSettings;
  killOnExit: boolean;
  output?: string;
  delay: number;
  timeout: number;
  watch: boolean;
  isolate: boolean;
  reporter: Reporter;
  bundle: BundleAgentOptions;
  runner: TestRunnerOptions;
}

export interface CliEnv {
  FRIDA_DEVICE?: string;
  FRIDA_HOST?: string;
  FRIDA_CERTIFICATE?: string;
  FRIDA_ORIGIN?: string;
  FRIDA_TOKEN?: string;
  FRIDA_DEVICE_OPTIONS?: string;
  FRIDA_TEST_REPORTER?: string;
  FRIDA_TEST_TIMEOUT_FACTOR?: string;
  FRIDA_TEST_WATCHDOG_GRACE_MS?: string;
}

export function parseTypedOption(option: string): [string, string | boolean | number] {
  const match = /^(.+?)=\((string|bool|int)\)(.+)$/s.exec(option);
  if (!match) fail(`Invalid option "${option}": expected name=(type)value, e.g. uid=(int)42; supported types are: string, bool, int`);
  const [, name, type, raw] = match;
  if (type === "string") return [name, raw];
  if (type === "bool") {
    if (raw === "true" || raw === "1") return [name, true];
    if (raw === "false" || raw === "0") return [name, false];
    fail(`Invalid option "${option}": a bool is true or false`);
  }
  const n = parseInteger(raw);
  if (n === undefined) fail(`Invalid option "${option}": not an int`);
  return [name, n];
}

export function parseEnvEntry(entry: string): [string, string] {
  const sep = entry.indexOf("=");
  if (sep <= 0) fail(`Invalid --env "${entry}": expected KEY=VALUE`);
  return [entry.slice(0, sep), entry.slice(sep + 1)];
}

// POSIX shell word splitting (matching Python shlex.split) for FRIDA_DEVICE_OPTIONS.
export function shellSplit(text: string): string[] {
  const words: string[] = [];
  let word: string | undefined;
  let quote: '"' | "'" | undefined;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === "'") {
      if (c === "'") quote = undefined;
      else word += c;
    } else if (quote === '"') {
      if (c === '"') quote = undefined;
      else if (c === "\\" && i + 1 < text.length && '"\\$`'.includes(text[i + 1])) word += text[++i];
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      word ??= "";
    } else if (c === "\\" && i + 1 < text.length) {
      word = (word ?? "") + text[++i];
    } else if (/\s/.test(c)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else {
      word = (word ?? "") + c;
    }
  }
  if (quote !== undefined) fail(`Unbalanced quote in "${text}"`);
  if (word !== undefined) words.push(word);
  return words;
}

function parseSeconds(value: string, name: string): number {
  const n = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
  if (!(n >= 0 && n <= MAX_TIMER_SECONDS)) fail(`${name} must be a non-negative number of seconds, at most ${MAX_TIMER_SECONDS}`);
  return n;
}

function parseNonNegativeInt(value: string, name: string, max: number = Number.MAX_SAFE_INTEGER): number {
  const n = parseInteger(value);
  if (n === undefined || n < 0 || n > max) {
    fail(`${name} must be a non-negative integer${max < Number.MAX_SAFE_INTEGER ? `, at most ${max}` : ""}`);
  }
  return n;
}

function parseFactor(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const n = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
  if (!(n > 0 && Number.isFinite(n))) fail(`Invalid ${name} "${value}": must be a decimal number greater than 0, e.g. 4 or 1.5`);
  return n;
}

function parseKeepaliveInterval(value: string): number {
  const n = parseInteger(value);
  if (n === undefined || n < -1) {
    fail("keepalive-interval must be an integer >= -1");
  }
  return n;
}

function oneOf<T extends string>(value: string | undefined, flag: string, choices: readonly T[]): T | undefined {
  if (value === undefined) return undefined;
  if (!(choices as readonly string[]).includes(value)) fail(`Invalid ${flag} "${value}": must be one of ${choices.join(", ")}`);
  return value as T;
}

export function parseCliOptions(args: string[], env: CliEnv = {}): CliOptions {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      device: { type: "string", short: "D" },
      usb: { type: "boolean", short: "U", default: false },
      remote: { type: "boolean", short: "R", default: false },
      host: { type: "string", short: "H" },
      certificate: { type: "string" },
      origin: { type: "string" },
      token: { type: "string" },
      "keepalive-interval": { type: "string" },
      "device-option": { type: "string", multiple: true, default: [] },

      spawn: { type: "string", short: "f" },
      file: { type: "string" },
      "attach-frontmost": { type: "boolean", short: "F", default: false },
      "attach-name": { type: "string", short: "n" },
      "attach-identifier": { type: "string", short: "N" },
      "attach-pid": { type: "string", short: "p" },
      stdio: { type: "string" },
      env: { type: "string", multiple: true, default: [] },
      aux: { type: "string", multiple: true, default: [] },
      realm: { type: "string" },
      exceptor: { type: "string" },
      "disable-unwind-broker": { type: "boolean", default: false },
      "disable-exit-monitor": { type: "boolean", default: false },
      "disable-thread-suspend-monitor": { type: "boolean", default: false },
      "linker-notifier-offset": { type: "string", multiple: true, default: [] },
      runtime: { type: "string" },
      pause: { type: "boolean", default: false },
      "kill-on-exit": { type: "boolean", default: false },

      output: { type: "string", short: "o" },
      delay: { type: "string", short: "d", default: "0" },
      timeout: { type: "string", short: "t", default: "600" },
      "timeout-factor": { type: "string" },
      "keep-bundle": { type: "boolean", short: "k", default: false },
      "allow-imports-from": { type: "string", multiple: true, default: [] },
      isolate: { type: "boolean", default: false },
      grep: { type: "string", short: "g" },
      reporter: { type: "string" },
      watch: { type: "boolean", short: "w", default: false },
      verbose: { type: "boolean", short: "v", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", default: false },
    },
  });

  if (values.help || values.version) {
    return {
      help: values.help,
      version: values.version,
      verbose: values.verbose,
      srcPaths: positionals,
      device: "local",
      deviceOptions: {},
      target: { pid: 1 },
      spawn: {},
      killOnExit: false,
      delay: 0,
      timeout: 0,
      watch: false,
      isolate: false,
      reporter: "pretty",
      bundle: {},
      runner: {},
    };
  }

  if (positionals.length === 0) {
    fail("Missing required argument <path>...");
  }

  const primaryDeviceFlags = [values.device !== undefined, values.usb, values.remote, values.host !== undefined].filter(Boolean).length;
  if (primaryDeviceFlags > 1) {
    fail("Only one of -D, -U, -R, and -H may be specified");
  }
  let deviceId = values.device;
  let host = values.host;
  if (primaryDeviceFlags === 0) {
    deviceId = env.FRIDA_DEVICE || undefined;
    if (deviceId === undefined) host = env.FRIDA_HOST || undefined;
  }

  let device: DeviceSelector;
  if (deviceId !== undefined) {
    device = { id: deviceId };
  } else if (host !== undefined || values.remote) {
    const certificate = values.certificate ?? (env.FRIDA_CERTIFICATE || undefined);
    const origin = values.origin ?? (env.FRIDA_ORIGIN || undefined);
    const token = values.token ?? (env.FRIDA_TOKEN || undefined);
    const keepaliveInterval = values["keepalive-interval"] !== undefined ? parseKeepaliveInterval(values["keepalive-interval"]) : undefined;
    const remoteOptions = {
      ...(certificate !== undefined && { certificate }),
      ...(origin !== undefined && { origin }),
      ...(token !== undefined && { token }),
      ...(keepaliveInterval !== undefined && { keepaliveInterval }),
    };
    device = host === undefined && Object.keys(remoteOptions).length === 0 ? "remote" : { host: host ?? "127.0.0.1", ...remoteOptions };
  } else if (values.usb) {
    device = "usb";
  } else {
    device = "local";
  }

  const deviceOptions: DeviceOptions = Object.fromEntries([
    ...shellSplit(env.FRIDA_DEVICE_OPTIONS ?? "").map(parseTypedOption),
    ...values["device-option"].map(parseTypedOption),
  ]);

  if (values.spawn !== undefined && values.file !== undefined) fail("--spawn and --file mean the same: give only one");
  const spawnTarget = values.spawn ?? values.file;

  const targetFlags = [
    spawnTarget !== undefined,
    values["attach-frontmost"],
    values["attach-name"] !== undefined,
    values["attach-identifier"] !== undefined,
    values["attach-pid"] !== undefined,
  ].filter(Boolean).length;
  if (targetFlags === 0) {
    fail("Must provide a target option: -f, -F, -n, -N, or -p");
  }
  if (targetFlags > 1) {
    fail("Must provide only one target option (-f, -F, -n, -N, or -p)");
  }

  let target: TargetDef;
  if (spawnTarget !== undefined) {
    target = { file: spawnTarget };
  } else if (values["attach-frontmost"]) {
    target = { frontmost: true };
  } else if (values["attach-name"] !== undefined) {
    target = { name: values["attach-name"] };
  } else if (values["attach-identifier"] !== undefined) {
    target = { identifier: values["attach-identifier"] };
  } else {
    const parsedPid = parseNonNegativeInt(values["attach-pid"]!, "attach-pid");
    if (parsedPid === 0) fail("Invalid pid: must be greater than 0");
    target = { pid: parsedPid };
  }

  const spawn: SpawnSettings = {};
  const stdio = oneOf(values.stdio, "--stdio", ["inherit", "pipe"] as const);
  if (stdio !== undefined) spawn.stdio = stdio;
  if (values.env.length > 0) spawn.env = Object.fromEntries(values.env.map(parseEnvEntry));
  if (values.aux.length > 0) spawn.aux = Object.fromEntries(values.aux.map(parseTypedOption));

  const session: SessionOptions = {};
  const realm = oneOf(values.realm, "--realm", ["native", "emulated"] as const);
  if (realm !== undefined) session.realm = realm as SessionOptions["realm"];
  const exceptor = oneOf(values.exceptor, "--exceptor", ["full", "handler-only", "off"] as const);
  if (exceptor !== undefined) session.exceptor = exceptor as SessionOptions["exceptor"];
  if (values["disable-unwind-broker"]) session.unwindBroker = false;
  if (values["disable-exit-monitor"]) session.exitMonitor = false;
  if (values["disable-thread-suspend-monitor"]) session.threadSuspendMonitor = false;
  if (values["linker-notifier-offset"].length > 0) {
    session.linkerNotifierOffsets = values["linker-notifier-offset"].map((offset) => {
      const n = parseInteger(offset, { hex: true });
      if (n === undefined || n < 0) fail(`Invalid --linker-notifier-offset "${offset}": expected a non-negative integer, decimal or 0x hex`);
      return n;
    });
  }

  const testNamePattern = values.grep;
  if (testNamePattern !== undefined) {
    try {
      new RegExp(testNamePattern, "i");
    } catch (error) {
      fail(`Invalid --grep "${testNamePattern}": ${(error as Error).message}`);
    }
  }
  const reporter =
    oneOf(values.reporter, "--reporter", REPORTERS) ?? oneOf(env.FRIDA_TEST_REPORTER || undefined, "FRIDA_TEST_REPORTER", REPORTERS) ?? "pretty";

  const timeoutFactor =
    parseFactor(values["timeout-factor"], "--timeout-factor") ?? parseFactor(env.FRIDA_TEST_TIMEOUT_FACTOR || undefined, "FRIDA_TEST_TIMEOUT_FACTOR");

  const watchdogGraceMs = env.FRIDA_TEST_WATCHDOG_GRACE_MS
    ? parseNonNegativeInt(env.FRIDA_TEST_WATCHDOG_GRACE_MS, "FRIDA_TEST_WATCHDOG_GRACE_MS", MAX_TIMER_SECONDS * 1000)
    : undefined;

  const runtime = oneOf(values.runtime, "--runtime", ["qjs", "v8"] as const) as AgentRuntime | undefined;

  const delay = parseSeconds(values.delay, "delay");
  const timeout = parseSeconds(values.timeout, "timeout");

  const spawns = "file" in target;
  if (values.isolate && !spawns) fail("--isolate requires a target to spawn (-f)");
  if (values.pause && !spawns) fail("--pause requires a target to spawn (-f)");
  if (values.isolate && values.watch) fail("--isolate cannot be combined with --watch, which reuses one target process");

  return {
    help: false,
    version: false,
    verbose: values.verbose,
    srcPaths: positionals,
    device,
    deviceOptions,
    target,
    spawn,
    killOnExit: values["kill-on-exit"],
    output: values.output,
    delay,
    timeout,
    watch: values.watch,
    isolate: values.isolate,
    reporter,
    bundle: { keep: values["keep-bundle"], allowImportsFrom: values["allow-imports-from"] },
    runner: {
      runtime,
      pause: values.pause,
      session,
      ...(testNamePattern !== undefined && { testNamePattern }),
      ...(timeoutFactor !== undefined && { timeoutFactor }),
      ...(watchdogGraceMs !== undefined && { watchdogGraceMs }),
    },
  };
}
