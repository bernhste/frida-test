#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const usage = `
  Usage: node scripts/devices.mjs <command> [options] [-- <frida-test options>]

  Runs the integration tests on the devices of frida-test-devices.yaml (see frida-test-devices.yaml.example), which
  has the format of frooky's frooky-devices.yaml. An Android device needs frida-server. An iOS Simulator or iPhone
  needs the target app of tests/target-apps/ios/ built with GADGET=1: it is restarted through the WebDriverAgent on
  port 8100 of the entry's host. Through Gadget the suites run on QuickJS only: V8 can't run in it on iOS.

  Commands:
    list                            Show the devices and whether they are reachable
    test                            Run the agent suites on the selected devices, on QuickJS and on V8 (--runtime
                                    after \`--\` for one of them). Several devices are tested at the same time, and
                                    the output of each is printed when it is done

  Options:
    -d, --device <name>             A device of frida-test-devices.yaml; can be given several times
    -a, --all                       All devices
    --cli                           Also run the CLI checks (Android only: they spawn and kill their target), on the
                                    default runtime of frida-test or the one of --runtime after \`--\`
    --local-simulator               The booted iOS Simulator of this Mac instead of a device of the file
    --attach                        With --local-simulator: attach to the process of the app built without GADGET=1
                                    instead of connecting to its Gadget, which also runs V8
    --appium <url>                  Restart the iOS app through this Appium server instead of the WebDriverAgent
    --no-restart                    Use the iOS app as it runs
    -h, --help                      Show this help message

  What follows \`--\` goes to frida-test, e.g. \`-- --runtime v8 -g toEqual ./tests/integration/suites/matchers.test.ts\`.
`;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG_NAME = "frida-test-devices.yaml";
const CONFIG_KEYS = { gadget: "text", simulator: "boolean", adb: "text", serial: "text" };
const GADGET_PORT = 27042;
const ADB_PORT = 5037;
const WDA_PORT = 8100;
const REACHABLE_TIMEOUT_MS = 2000;
const WEBDRIVER_TIMEOUT_MS = 60_000;
const GADGET_CLOSE_TIMEOUT_MS = 5000;
const GADGET_OPEN_TIMEOUT_MS = 30_000;
const GADGET_RPC_TIMEOUT_MS = 5000;
const APP_STOP_TIMEOUT_MS = 10_000;
const APP_NOT_RUNNING = 1;
const IOS_APP = process.env.FRIDA_TEST_APP ?? "org.frida-test.target";
// Runs in the app of a Gadget, with C functions only: GumJS has no ObjC bridge of its own.
const READ_BUNDLE_ID = `
  const call = (name, result, types, ...args) => new NativeFunction(Module.getGlobalExportByName(name), result, types)(...args);
  rpc.exports.bundleId = () => {
    const id = call("CFBundleGetIdentifier", "pointer", ["pointer"], call("CFBundleGetMainBundle", "pointer", []));
    const text = Memory.alloc(256);
    const kCFStringEncodingUTF8 = 0x08000100;
    return call("CFStringGetCString", "bool", ["pointer", "pointer", "long", "uint32"], id, text, 256, kCFStringEncodingUTF8) ? text.readUtf8String() : null;
  };
`;
const LOCAL_SIMULATOR = {
  name: "local-simulator",
  platform: "ios",
  kind: "simulator",
  address: `127.0.0.1:${GADGET_PORT}`,
  label: "booted Simulator",
  local: true,
};
const ANDROID_TARGET = "com.android.settings";
const SUITES = "./tests/integration/suites/";
const CLI_CHECKS = ["load-error", "aborted-run", "reporting"];
const RUNTIMES = ["qjs", "v8"];

class UsageError extends Error {}

function withPort(where, key, address, defaultPort) {
  const match = /^[^\s:/]+(?::(\d{1,5}))?$/.exec(address);
  if (!match || (match[1] && !(Number(match[1]) > 0 && Number(match[1]) < 65536))) {
    throw new UsageError(`${where}: '${key}' must be <host> or <host>:<port>, not '${address}'`);
  }
  return match[1] ? address : `${address}:${defaultPort}`;
}

// Not a YAML parser: one `<name>: { <key>: <value>, ... }` per line is all the file of frooky uses.
function parseDeviceConfig(text) {
  const devices = [];
  text.split("\n").forEach((rawLine, index) => {
    const line = rawLine.replace(/(^|\s)#.*$/, "").trim();
    if (line === "") {
      return;
    }
    const where = `${CONFIG_NAME}:${index + 1}`;
    const match = /^["']?([^"':{}]+)["']?\s*:\s*\{(.*)\}$/.exec(line);
    if (!match) {
      throw new UsageError(`${where}: expected \`<name>: { gadget: <host> }\` or \`<name>: { adb: <host>, serial: <serial> }\` on one line`);
    }
    const entry = {};
    for (const pair of match[2].split(",").filter((part) => part.trim() !== "")) {
      const [key, value] = pair.split(/:(.*)/s).map((part) => part?.trim().replace(/^["'](.*)["']$/, "$1"));
      if (!(key in CONFIG_KEYS)) {
        throw new UsageError(`${where}: unknown key '${key}' (allowed: ${Object.keys(CONFIG_KEYS).join(", ")})`);
      }
      if (CONFIG_KEYS[key] === "boolean" && value !== "true" && value !== "false") {
        throw new UsageError(`${where}: '${key}' must be true or false`);
      }
      if (!value) {
        throw new UsageError(`${where}: '${key}' has no value`);
      }
      entry[key] = CONFIG_KEYS[key] === "boolean" ? value === "true" : value;
    }
    if ("gadget" in entry === "adb" in entry) {
      throw new UsageError(`${where}: needs either 'gadget' or 'adb'`);
    }
    const name = match[1].trim();
    if ("gadget" in entry) {
      if ("serial" in entry) {
        throw new UsageError(`${where}: 'serial' only applies to 'adb'`);
      }
      const address = withPort(where, "gadget", entry.gadget, GADGET_PORT);
      devices.push({ name, platform: "ios", kind: entry.simulator ? "simulator" : "device", address, label: `Gadget at ${address}` });
    } else {
      if ("simulator" in entry) {
        throw new UsageError(`${where}: 'simulator' only applies to 'gadget'`);
      }
      if (!entry.serial) {
        throw new UsageError(`${where}: 'adb' needs the 'serial' of the device`);
      }
      const address = withPort(where, "adb", entry.adb, ADB_PORT);
      const kind = entry.serial.startsWith("emulator-") ? "emulator" : "device";
      devices.push({ name, platform: "android", kind, address, serial: entry.serial, label: `${entry.serial} at adb server ${address}` });
    }
  });
  return devices;
}

async function loadDevices() {
  const text = await readFile(path.join(root, CONFIG_NAME), "utf8").catch(() => null);
  if (text === null) {
    throw new UsageError(`No ${CONFIG_NAME}: copy ${CONFIG_NAME}.example and put in your addresses`);
  }
  return parseDeviceConfig(text);
}

function portOpen(address) {
  const [host, port] = address.split(":");
  return new Promise((resolve) => {
    const socket = net.connect({ host, port: Number(port), timeout: REACHABLE_TIMEOUT_MS });
    const done = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

// A device tested next to others collects its output in `log`, which is printed as one block; without `log` it is printed live.
function say(log, text) {
  if (log) {
    log.push(`${text}\n`);
  } else {
    console.log(text);
  }
}

function run(command, env = {}, log = null) {
  return new Promise((resolve) => {
    const child = spawn(command[0], command.slice(1), {
      cwd: root,
      stdio: log ? ["ignore", "pipe", "pipe"] : "inherit",
      env: { ...process.env, ...env },
    });
    if (log) {
      child.stdout.on("data", (chunk) => log.push(chunk));
      child.stderr.on("data", (chunk) => log.push(chunk));
    }
    child.on("error", () => resolve(1));
    child.on("close", (code) => resolve(code ?? 1));
  });
}

function capture(command, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(command[0], command.slice(1), { cwd: root, env: { ...process.env, ...env } });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.on("error", () => resolve(""));
    child.on("close", () => resolve(output));
  });
}

async function waitUntil(condition, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

// "unresponsive" isn't "closed": iOS freezes the socket of a suspended app, which keeps the port but answers nothing.
function gadgetState(address) {
  const [host, port] = address.split(":");
  return new Promise((resolve) => {
    const socket = net.connect({ host, port: Number(port) });
    const done = (state) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(state);
    };
    const timer = setTimeout(() => done("unresponsive"), REACHABLE_TIMEOUT_MS);
    socket.once("connect", () => {
      socket.write(
        `GET /ws HTTP/1.1\r\nHost: ${address}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
      );
    });
    socket.once("data", () => done("open"));
    socket.once("error", () => done("closed"));
    socket.once("close", () => done("closed"));
  });
}

async function gadgetBundleId(address) {
  const { default: frida } = await import("frida");
  const cancellable = new frida.Cancellable();
  const timer = setTimeout(() => cancellable.cancel(), GADGET_RPC_TIMEOUT_MS);
  const manager = frida.getDeviceManager();
  let session;
  try {
    const remote = await manager.addRemoteDevice(address, {}, cancellable);
    session = await remote.attach("Gadget", {}, cancellable);
    const script = await session.createScript(READ_BUNDLE_ID, {}, cancellable);
    await script.load(cancellable);
    return await script.exports.bundleId(cancellable);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    await session?.detach().catch(() => {});
    await manager.removeRemoteDevice(address).catch(() => {});
  }
}

function runtimesOf(device) {
  // V8 writes code at run time. An iPhone without a jailbreak doesn't allow that, and in the Simulator the V8 of Gadget
  // crashes the app when it does (EXC_BAD_ACCESS in gum-js-loop), while the V8 of an attached agent runs.
  return device.platform === "ios" && !device.attach ? ["qjs"] : RUNTIMES;
}

function deviceEnv(device) {
  // adb and frida both read it, and frida uses one adb server per process.
  return device.platform === "android" ? { ADB_SERVER_SOCKET: `tcp:${device.address}` } : {};
}

function targetArgs(device) {
  if (device.platform === "android") {
    return ["-D", device.serial, "-f", ANDROID_TARGET];
  }
  return device.attach ? ["-D", "local", "-p", device.pid] : ["-H", device.address, "-n", "Gadget"];
}

function webDriverAgentUrl(device) {
  return `http://${device.address.split(":")[0]}:${WDA_PORT}`;
}

async function unreachableReason(device, { appium, noRestart } = {}) {
  if (device.platform === "android") {
    if (!(await portOpen(device.address))) {
      return "no adb server answers";
    }
    const state = (await capture(["adb", "-s", device.serial, "get-state"], deviceEnv(device))).trim();
    return state === "device" ? null : `the adb server has no device ${device.serial}`;
  }
  if (noRestart) {
    return (await gadgetState(device.address)) === "open" ? null : "no Frida Gadget answers: open the app";
  }
  if (device.local || appium) {
    return null;
  }
  return (await portOpen(webDriverAgentUrl(device).replace("http://", ""))) ? null : `no WebDriverAgent answers at ${webDriverAgentUrl(device)}`;
}

async function webDriver(baseUrl, method, pathname, body) {
  const response = await fetch(baseUrl + pathname, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(WEBDRIVER_TIMEOUT_MS),
  });
  const answer = await response.json();
  if (!response.ok) {
    throw new Error(answer?.value?.message ?? `HTTP ${response.status} from ${baseUrl}${pathname}`);
  }
  return answer.value;
}

// An Appium server starts and drives a WebDriverAgent of its own. Without one, the WebDriverAgent that runs on the
// device takes the same commands under its own paths.
async function openAppSession(device, appium) {
  if (appium) {
    const capabilities = { platformName: "iOS", "appium:automationName": "XCUITest", "appium:noReset": true, "appium:autoLaunch": false };
    const { sessionId } = await webDriver(appium, "POST", "/session", { capabilities: { alwaysMatch: capabilities } });
    const execute = (script, args) => webDriver(appium, "POST", `/session/${sessionId}/execute/sync`, { script, args });
    return {
      terminate: (bundleId) => execute("mobile: terminateApp", [{ bundleId }]),
      activate: (bundleId) => execute("mobile: activateApp", [{ bundleId }]),
      state: (bundleId) => execute("mobile: queryAppState", [{ bundleId }]),
      close: () => webDriver(appium, "DELETE", `/session/${sessionId}`),
    };
  }
  const agent = webDriverAgentUrl(device);
  const { sessionId } = await webDriver(agent, "POST", "/session", { capabilities: { alwaysMatch: { shouldWaitForQuiescence: false } } });
  return {
    terminate: (bundleId) => webDriver(agent, "POST", `/session/${sessionId}/wda/apps/terminate`, { bundleId }),
    activate: (bundleId) => webDriver(agent, "POST", `/session/${sessionId}/wda/apps/activate`, { bundleId }),
    state: (bundleId) => webDriver(agent, "POST", `/session/${sessionId}/wda/apps/state`, { bundleId }),
    close: () => webDriver(agent, "DELETE", `/session/${sessionId}`),
  };
}

async function stopIosApp(session, bundleId) {
  await waitUntil(async () => {
    await session.terminate(bundleId).catch(() => {});
    return (await session.state(bundleId).catch(() => APP_NOT_RUNNING)) <= APP_NOT_RUNNING;
  }, APP_STOP_TIMEOUT_MS);
}

// Every app with Frida Gadget listens on the same port, e.g. a target app of frooky, also when it is in the background.
async function freeGadgetPort(session, address, log) {
  const stopped = [];
  while (!(await waitUntil(async () => (await gadgetState(address)) === "closed", GADGET_CLOSE_TIMEOUT_MS))) {
    const holder = await gadgetBundleId(address);
    if (!holder || stopped.includes(holder)) {
      const reason = (await gadgetState(address)) === "unresponsive" ? "doesn't answer, probably as a suspended app holds it" : "stays open";
      throw new Error(`The port of Frida Gadget at ${address} ${reason}: close ${holder ?? "the app that holds it"} on the device`);
    }
    say(log, `Closing ${holder}, which holds the port of Frida Gadget`);
    await stopIosApp(session, holder);
    stopped.push(holder);
  }
}

async function restartIosApp(device, { appium }, log) {
  if (device.local) {
    // prints e.g. `org.frida-test.target: 12345`
    device.pid = (await capture(["xcrun", "simctl", "launch", "--terminate-running-process", "booted", IOS_APP])).trim().split(" ").pop();
    if (!/^\d+$/.test(device.pid)) {
      throw new Error(
        `${IOS_APP} did not launch in the booted Simulator (\`make build GADGET=1 && make install GADGET=1\` in tests/target-apps/ios/)`,
      );
    }
  } else {
    const session = await openAppSession(device, appium);
    try {
      await stopIosApp(session, IOS_APP);
      await freeGadgetPort(session, device.address, log);
      await session.activate(IOS_APP);
    } finally {
      await session.close().catch(() => {});
    }
  }
  if (device.attach) {
    return;
  }
  if (!(await waitUntil(async () => (await gadgetState(device.address)) === "open", GADGET_OPEN_TIMEOUT_MS))) {
    throw new Error(
      `${IOS_APP} does not listen at ${device.address}: is it built and installed with GADGET=1, and with GADGET_ADDRESS=0.0.0.0 for another machine (tests/target-apps/ios/)?`,
    );
  }
}

// Only frida-test's own parser tells a path from the value of an option, e.g. in `-g tests`.
async function parseFridaTestArgs(args) {
  const { parseCliOptions } = await import(pathToFileURL(path.join(root, "dist", "host", "cli-options.js")).href);
  let parsed;
  try {
    // The parser requires a target and a path, which testDevice adds.
    parsed = parseCliOptions(["-f", ANDROID_TARGET, SUITES, ...args]);
  } catch (error) {
    throw new UsageError(`Options of frida-test: ${error.message}`);
  }
  if (parsed.help || parsed.version) {
    throw new UsageError("--help and --version of frida-test run no tests: use `npx frida-test`");
  }
  return { hasPaths: parsed.srcPaths.length > 1, runtime: parsed.runner.runtime };
}

async function testDevice(device, options, log) {
  const { cli, fridaTestArgs, hasPaths, runtime: givenRuntime, noRestart } = options;
  const reason = await unreachableReason(device, options);
  if (reason) {
    say(log, `Not reachable: ${reason}`);
    return [{ what: "reachable", ok: false }];
  }
  const env = deviceEnv(device);
  const paths = hasPaths ? [] : [SUITES];
  const runtimes = givenRuntime ? [null] : runtimesOf(device);
  const results = [];
  for (const runtime of runtimes) {
    const what = runtime ? `suites (${runtime})` : "suites";
    // A fresh app for every run: the one before may have left hooks, or have crashed the app.
    if (device.platform === "ios" && !noRestart) {
      try {
        await restartIosApp(device, options, log);
      } catch (error) {
        say(log, `Cannot restart the app: ${error.message}`);
        results.push({ what, ok: false });
        continue;
      }
    }
    const runtimeArgs = runtime ? ["--runtime", runtime] : [];
    const code = await run([process.execPath, "bin/frida-test.js", ...targetArgs(device), ...runtimeArgs, ...fridaTestArgs, ...paths], env, log);
    results.push({ what, ok: code === 0 });
  }
  if (cli && device.platform === "android") {
    const runtimeArgs = givenRuntime ? ["--runtime", givenRuntime] : [];
    for (const check of CLI_CHECKS) {
      const code = await run([process.execPath, `tests/integration/cli/${check}.mjs`, ...targetArgs(device), ...runtimeArgs], env, log);
      results.push({ what: `CLI check ${check}`, ok: code === 0 });
    }
  }
  return results;
}

function parseArguments(argv) {
  const separator = argv.indexOf("--");
  const own = separator === -1 ? argv : argv.slice(0, separator);
  const options = {
    command: null,
    names: [],
    all: false,
    cli: false,
    help: false,
    localSimulator: false,
    attach: false,
    noRestart: false,
    appium: null,
  };
  options.fridaTestArgs = separator === -1 ? [] : argv.slice(separator + 1);
  for (let i = 0; i < own.length; i++) {
    const arg = own[i];
    if (arg === "-h" || arg === "--help") {
      options.help = true;
    } else if (arg === "-a" || arg === "--all") {
      options.all = true;
    } else if (arg === "--cli") {
      options.cli = true;
    } else if (arg === "--local-simulator") {
      options.localSimulator = true;
    } else if (arg === "--attach") {
      options.attach = true;
    } else if (arg === "--no-restart") {
      options.noRestart = true;
    } else if (arg === "--appium") {
      if (!/^https?:\/\//.test(own[i + 1] ?? "")) {
        throw new UsageError("--appium needs the URL of an Appium server, e.g. http://192.0.2.20:4723");
      }
      options.appium = own[++i].replace(/\/$/, "");
    } else if (arg === "-d" || arg === "--device") {
      if (own[i + 1] === undefined) {
        throw new UsageError(`${arg} needs the name of a device`);
      }
      options.names.push(own[++i]);
    } else if (!arg.startsWith("-") && options.command === null) {
      options.command = arg;
    } else {
      throw new UsageError(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

function selectDevices(devices, { names, all }) {
  const unknown = names.filter((name) => !devices.some((device) => device.name === name));
  if (unknown.length > 0) {
    throw new UsageError(`No device ${unknown.join(", ")} in ${CONFIG_NAME} (it has: ${devices.map((device) => device.name).join(", ")})`);
  }
  if (!all && names.length === 0) {
    throw new UsageError("Select devices with -d <name>, -a or --local-simulator");
  }
  return devices.filter((device) => all || names.includes(device.name));
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    console.log(usage);
    return;
  }
  if (options.command === null) {
    throw new UsageError("Missing command: list or test");
  }
  const devices = options.localSimulator ? [] : await loadDevices();

  if (options.command === "list") {
    const states = await Promise.all(
      devices.map(async (device) => {
        const reason = await unreachableReason(device, options);
        if (reason) {
          return `offline (${reason})`;
        }
        // `test` starts the app, so a closed Gadget is no problem.
        return device.platform === "ios" ? `ready (Gadget: ${await gadgetState(device.address)})` : "ready";
      }),
    );
    devices.forEach((device, index) => {
      console.log(`${device.name.padEnd(16)} ${`${device.platform} ${device.kind}`.padEnd(18)} ${device.label.padEnd(48)} ${states[index]}`);
    });
    return;
  }
  if (options.command !== "test") {
    throw new UsageError(`Unknown command: ${options.command}`);
  }

  if (options.attach && (!options.localSimulator || options.noRestart)) {
    throw new UsageError("--attach needs --local-simulator, and the script to launch the app");
  }
  if (options.localSimulator && (options.all || options.names.length > 0)) {
    throw new UsageError("--local-simulator tests no device of the file: leave out -d and -a");
  }
  const selected = options.localSimulator ? [{ ...LOCAL_SIMULATOR, attach: options.attach }] : selectDevices(devices, options);
  if (selected.length === 0) {
    throw new UsageError(`${CONFIG_NAME} has no device`);
  }
  if ((await run(["npx", "--no-install", "tsc", "-b"])) !== 0) {
    process.exitCode = 1;
    return;
  }
  Object.assign(options, await parseFridaTestArgs(options.fridaTestArgs));
  // Each device has its own target, so they are tested at the same time; the runs on one device follow each other.
  const together = selected.length > 1;
  const perDevice = await Promise.all(
    selected.map(async (device) => {
      const title = `\n===== ${device.name} (${device.platform} ${device.kind}, ${device.label}) =====`;
      const log = together ? [] : null;
      if (!together) {
        console.log(title);
      }
      const results = await testDevice(device, options, log);
      if (together) {
        console.log(title);
        process.stdout.write(Buffer.concat(log.map((chunk) => Buffer.from(chunk))));
      }
      return results.map((result) => ({ device: device.name, ...result }));
    }),
  );
  const summary = perDevice.flat();
  console.log("\n===== Summary =====");
  for (const { device, what, ok } of summary) {
    console.log(`${ok ? "passed" : "FAILED"}  ${device}: ${what}`);
  }
  process.exitCode = summary.every((result) => result.ok) ? 0 : 1;
}

main().catch((error) => {
  if (!(error instanceof UsageError)) {
    throw error;
  }
  console.error(`${error.message}\n${usage}`);
  process.exitCode = 2;
});
