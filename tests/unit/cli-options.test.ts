import { describe, expect, it } from "@jest/globals";
import { CliError, MAX_TIMER_SECONDS, parseCliOptions, parseEnvEntry, parseTypedOption, shellSplit } from "../../src/host/cli-options.js";

const parse = (line: string, env = {}) => parseCliOptions(line.split(" ").filter(Boolean), env);

describe("parseCliOptions", () => {
  it("writes the report to --output or -o", () => {
    expect(parse("-f x --output r.json ./t").output).toBe("r.json");
    expect(parse("-f x -o r.json ./t").output).toBe("r.json");
    expect(parse("-f x ./t").output).toBeUndefined();
    expect(() => parse("-f x --out r.json ./t")).toThrow("Unknown option '--out'");
  });

  it("asks for the version without a target or a directory", () => {
    expect(parse("--version")).toMatchObject({ version: true, help: false });
    expect(parse("-f x ./t").version).toBe(false);
  });

  it("defaults to the local device, as frida does", () => {
    const options = parse("-f com.a ./tests");
    expect(options.device).toBe("local");
    expect(options.deviceOptions).toEqual({});
    expect(options.target).toEqual({ file: "com.a" });
    expect(options.srcPaths).toEqual(["./tests"]);
    expect(options.spawn).toEqual({});
    expect(options.runner).toEqual({ runtime: undefined, pause: false, session: {} });
    expect(options.timeout).toBe(600);
  });

  describe("device options", () => {
    it("selects -D, -U, -R and -H", () => {
      expect(parse("-D emulator-5554 -f x ./t").device).toEqual({ id: "emulator-5554" });
      expect(parse("-U -f x ./t").device).toBe("usb");
      expect(parse("-R -f x ./t").device).toBe("remote");
      expect(parse("-H 1.2.3.4:27042 -f x ./t").device).toEqual({ host: "1.2.3.4:27042" });
    });

    it("takes the last -D and -f when given twice, as frida's argparse does", () => {
      const options = parse("-D a -D b -f x -f y ./t");
      expect(options.device).toEqual({ id: "b" });
      expect(options.target).toEqual({ file: "y" });
    });

    it("spawns with --spawn and with frida's --file", () => {
      expect(parse("--spawn com.a ./t").target).toEqual({ file: "com.a" });
      expect(parse("--file com.a ./t").target).toEqual({ file: "com.a" });
      expect(() => parse("--spawn a --file b ./t")).toThrow("--spawn and --file mean the same: give only one");
    });

    it("rejects more than one of -D, -U, -R and -H with frida's message", () => {
      expect(() => parse("-D x -U -f x ./t")).toThrow("Only one of -D, -U, -R, and -H may be specified");
      expect(() => parse("-R -H h -f x ./t")).toThrow(CliError);
    });

    it("passes remote options with -H, and with -R to 127.0.0.1", () => {
      expect(parse("-H h:1 --token t --origin o --certificate c --keepalive-interval 5 -p 3 ./t").device).toEqual({
        host: "h:1",
        token: "t",
        origin: "o",
        certificate: "c",
        keepaliveInterval: 5,
      });
      expect(parse("-R --token t -p 3 ./t").device).toEqual({ host: "127.0.0.1", token: "t" });
    });

    it("ignores remote options without -R or -H, as frida does", () => {
      expect(parse("--token t -f x ./t").device).toBe("local");
      expect(parse("-U --token t -f x ./t").device).toBe("usb");
    });

    it("uses $FRIDA_DEVICE, then $FRIDA_HOST, when no device option is given", () => {
      expect(parse("-f x ./t", { FRIDA_DEVICE: "emulator-5554", FRIDA_HOST: "h" }).device).toEqual({ id: "emulator-5554" });
      expect(parse("-f x ./t", { FRIDA_HOST: "h:2", FRIDA_TOKEN: "t" }).device).toEqual({ host: "h:2", token: "t" });
      expect(parse("-U -f x ./t", { FRIDA_DEVICE: "emulator-5554" }).device).toBe("usb");
      expect(parse("-H h -f x ./t", { FRIDA_DEVICE: "emulator-5554" }).device).toEqual({ host: "h" });
    });

    it("takes $FRIDA_CERTIFICATE, $FRIDA_ORIGIN and $FRIDA_TOKEN unless given as options", () => {
      const env = { FRIDA_CERTIFICATE: "c", FRIDA_ORIGIN: "o", FRIDA_TOKEN: "env" };
      expect(parse("-H h --token cli -f x ./t", env).device).toEqual({ host: "h", certificate: "c", origin: "o", token: "cli" });
    });

    it("parses --device-option and $FRIDA_DEVICE_OPTIONS, the option winning", () => {
      const env = { FRIDA_DEVICE_OPTIONS: "'control-endpoint=(string)localabstract:/a b' retries=(int)3" };
      expect(parse("--device-option retries=(int)5 -f x ./t", env).deviceOptions).toEqual({
        "control-endpoint": "localabstract:/a b",
        retries: 5,
      });
    });
  });

  describe("target options", () => {
    it("parses the attach options", () => {
      expect(parse("-F ./t").target).toEqual({ frontmost: true });
      expect(parse("-n cat ./t").target).toEqual({ name: "cat" });
      expect(parse("-N com.a ./t").target).toEqual({ identifier: "com.a" });
      expect(parse("-p 12 ./t").target).toEqual({ pid: 12 });
    });

    it("rejects several target options and none", () => {
      expect(() => parse("-f x -p 3 ./t")).toThrow(/only one target option/);
      expect(() => parse("./t")).toThrow(/Must provide a target option/);
      expect(() => parse("-f x")).toThrow(/Missing required argument/);
      expect(() => parse("-p 0 ./t")).toThrow(/Invalid pid/);
    });

    it("parses the spawn options --stdio, --env and --aux", () => {
      const options = parse("-f x --stdio pipe --env A=1 --env B=x=y --env C= --aux uid=(int)42 --aux name=(string)n ./t");
      expect(options.spawn).toEqual({ stdio: "pipe", env: { A: "1", B: "x=y", C: "" }, aux: { uid: 42, name: "n" } });
      expect(() => parse("-f x --stdio null ./t")).toThrow(/Invalid --stdio "null": must be one of inherit, pipe/);
      expect(() => parse("-f x --env =1 ./t")).toThrow(/expected KEY=VALUE/);
    });

    it("parses the session options", () => {
      const options = parse(
        "-p 3 --realm emulated --exceptor off --disable-unwind-broker --disable-exit-monitor --disable-thread-suspend-monitor --linker-notifier-offset 0x10 --linker-notifier-offset 32 ./t",
      );
      expect(options.runner.session).toEqual({
        realm: "emulated",
        exceptor: "off",
        unwindBroker: false,
        exitMonitor: false,
        threadSuspendMonitor: false,
        linkerNotifierOffsets: [16, 32],
      });
      expect(() => parse("-p 3 --realm x ./t")).toThrow(/Invalid --realm/);
      expect(() => parse("-p 3 --exceptor x ./t")).toThrow(/Invalid --exceptor/);
      expect(() => parse("-p 3 --linker-notifier-offset zz ./t")).toThrow(/Invalid --linker-notifier-offset/);
      for (const offset of ["-1", "1e3", "0x", ""]) {
        expect(() => parseCliOptions(["-p", "3", `--linker-notifier-offset=${offset}`, "./t"])).toThrow(/Invalid --linker-notifier-offset/);
      }
    });

    it("parses --runtime, --pause and --kill-on-exit", () => {
      const options = parse("-f x --runtime v8 --pause --kill-on-exit ./t");
      expect(options.runner).toMatchObject({ runtime: "v8", pause: true });
      expect(options.killOnExit).toBe(true);
      expect(() => parse("-f x --runtime js ./t")).toThrow(/Invalid --runtime/);
      expect(() => parse("-p 3 --pause ./t")).toThrow(/--pause requires/);
    });
  });

  describe("test options", () => {
    it("takes -t in seconds", () => {
      expect(parse("-t 1.5 -f x ./t").timeout).toBe(1.5);
      expect(parse("-t 0 -f x ./t").timeout).toBe(0);
      expect(() => parse("--timeout=-1 -f x ./t")).toThrow(/timeout must be/);
      expect(() => parse("-t soon -f x ./t")).toThrow(/timeout must be/);
      expect(() => parse("-t inf -f x ./t")).toThrow(/timeout must be/);
    });

    it("rejects numbers that Number() would take but are not written as such", () => {
      for (const value of ["0x10", "1e3", "0b1", " 1"]) {
        expect(() => parseCliOptions(["-t", value, "-f", "x", "./t"])).toThrow(/timeout must be/);
        expect(() => parseCliOptions(["-d", value, "-f", "x", "./t"])).toThrow(/delay must be/);
        expect(() => parseCliOptions(["-p", value, "./t"])).toThrow(/attach-pid must be/);
      }
      expect(() => parseCliOptions(["-t", "", "-f", "x", "./t"])).toThrow(/timeout must be/);
      expect(() => parseCliOptions(["-d", "", "-f", "x", "./t"])).toThrow(/delay must be/);
      expect(() => parseCliOptions(["-p", "", "./t"])).toThrow(/attach-pid must be/);
      expect(() => parseCliOptions(["-p", "99999999999999999999", "./t"])).toThrow(/attach-pid must be/);
      expect(() => parseCliOptions(["-H", "h", "--keepalive-interval", "", "-p", "1", "./t"])).toThrow(/keepalive-interval must be/);
      expect(() => parseCliOptions(["-H", "h", "--keepalive-interval", "1.5", "-p", "1", "./t"])).toThrow(/keepalive-interval must be/);
    });

    it("takes fractions of a second for -t and -d", () => {
      expect(parse("-t 1.5 -d 0.5 -f x ./t")).toMatchObject({ timeout: 1.5, delay: 0.5 });
    });

    it("limits -t and -d to what a timer can wait", () => {
      expect(parse(`-t ${MAX_TIMER_SECONDS} -d ${MAX_TIMER_SECONDS} -f x ./t`)).toMatchObject({
        timeout: MAX_TIMER_SECONDS,
        delay: MAX_TIMER_SECONDS,
      });
      expect(() => parse(`-t ${MAX_TIMER_SECONDS + 1} -f x ./t`)).toThrow(/timeout must be .* at most 2147483/);
      expect(() => parse(`-d ${MAX_TIMER_SECONDS + 1} -f x ./t`)).toThrow(/delay must be .* at most 2147483/);
    });

    it("parses -g/--grep and rejects an invalid regular expression", () => {
      expect(parse("-f x -g ssl|pinning ./t").runner.testNamePattern).toBe("ssl|pinning");
      expect(parse("-f x --grep ^Hooks ./t").runner.testNamePattern).toBe("^Hooks");
      expect(parse("-f x ./t").runner).not.toHaveProperty("testNamePattern");
      expect(() => parse("-f x -g ( ./t")).toThrow(/Invalid --grep "\("/);
    });

    it("parses --reporter", () => {
      expect(parse("-f x ./t").reporter).toBe("pretty");
      expect(parse("-f x --reporter ndjson ./t").reporter).toBe("ndjson");
      expect(parse("-f x --reporter failures ./t").reporter).toBe("failures");
      expect(() => parse("-f x --reporter json ./t")).toThrow(/Invalid --reporter "json": must be one of pretty, ndjson, failures/);
    });

    it("takes the reporter from $FRIDA_TEST_REPORTER unless --reporter is given", () => {
      expect(parse("-f x ./t", { FRIDA_TEST_REPORTER: "failures" }).reporter).toBe("failures");
      expect(parse("-f x ./t", { FRIDA_TEST_REPORTER: "ndjson" }).reporter).toBe("ndjson");
      expect(parse("-f x ./t", { FRIDA_TEST_REPORTER: "" }).reporter).toBe("pretty");
      expect(parse("-f x --reporter pretty ./t", { FRIDA_TEST_REPORTER: "failures" }).reporter).toBe("pretty");
      expect(parse("-f x --reporter failures ./t", { FRIDA_TEST_REPORTER: "json" }).reporter).toBe("failures");
    });

    it("rejects an unknown $FRIDA_TEST_REPORTER like an unknown --reporter", () => {
      expect(() => parse("-f x ./t", { FRIDA_TEST_REPORTER: "json" })).toThrow(CliError);
      expect(() => parse("-f x ./t", { FRIDA_TEST_REPORTER: "json" })).toThrow(
        /Invalid FRIDA_TEST_REPORTER "json": must be one of pretty, ndjson, failures/,
      );
    });

    it("takes the grace of the blocked-agent watchdog from $FRIDA_TEST_WATCHDOG_GRACE_MS", () => {
      expect(parse("-f x ./t").runner).not.toHaveProperty("watchdogGraceMs");
      expect(parse("-f x ./t", { FRIDA_TEST_WATCHDOG_GRACE_MS: "" }).runner).not.toHaveProperty("watchdogGraceMs");
      expect(parse("-f x ./t", { FRIDA_TEST_WATCHDOG_GRACE_MS: "1000" }).runner.watchdogGraceMs).toBe(1000);
      expect(parse("-f x ./t", { FRIDA_TEST_WATCHDOG_GRACE_MS: "0" }).runner.watchdogGraceMs).toBe(0);
      for (const value of ["-1", "1.5", "soon", "99999999999"]) {
        expect(() => parse("-f x ./t", { FRIDA_TEST_WATCHDOG_GRACE_MS: value })).toThrow(
          /FRIDA_TEST_WATCHDOG_GRACE_MS must be a non-negative integer/,
        );
      }
    });

    it("takes the timeout factor from --timeout-factor, then from $FRIDA_TEST_TIMEOUT_FACTOR", () => {
      expect(parse("-f x ./t").runner).not.toHaveProperty("timeoutFactor");
      expect(parse("-f x ./t", { FRIDA_TEST_TIMEOUT_FACTOR: "" }).runner).not.toHaveProperty("timeoutFactor");
      expect(parse("-f x --timeout-factor 4 ./t").runner.timeoutFactor).toBe(4);
      expect(parse("-f x --timeout-factor 1.5 ./t").runner.timeoutFactor).toBe(1.5);
      expect(parse("-f x ./t", { FRIDA_TEST_TIMEOUT_FACTOR: "0.5" }).runner.timeoutFactor).toBe(0.5);
      expect(parse("-f x --timeout-factor 4 ./t", { FRIDA_TEST_TIMEOUT_FACTOR: "2" }).runner.timeoutFactor).toBe(4);
    });

    it.each(["0", "0.0", "-1", "abc", "NaN", "Infinity", "1e3", "0x10", " 1", "9".repeat(400)])("rejects the timeout factor %j", (value) => {
      const message = (name: string) => `Invalid ${name} "${value}": must be a decimal number greater than 0, e.g. 4 or 1.5`;
      const parseOption = () => parseCliOptions(["-f", "x", `--timeout-factor=${value}`, "./t"]);
      const parseVariable = () => parse("-f x ./t", { FRIDA_TEST_TIMEOUT_FACTOR: value });
      expect(parseOption).toThrow(CliError);
      expect(parseOption).toThrow(message("--timeout-factor"));
      expect(parseVariable).toThrow(CliError);
      expect(parseVariable).toThrow(message("FRIDA_TEST_TIMEOUT_FACTOR"));
    });

    it("rejects an empty --timeout-factor", () => {
      expect(() => parseCliOptions(["-f", "x", "--timeout-factor=", "./t"])).toThrow('Invalid --timeout-factor ""');
    });

    it("collects the folders of --allow-imports-from", () => {
      expect(parse("-p 3 ./t").bundle).toEqual({ keep: false, allowImportsFrom: [] });
      expect(parse("-p 3 -k --allow-imports-from ../a --allow-imports-from ../b ./t").bundle).toEqual({
        keep: true,
        allowImportsFrom: ["../a", "../b"],
      });
    });

    it("keeps the checks of --isolate", () => {
      expect(() => parse("-p 3 --isolate ./t")).toThrow(/--isolate requires/);
      expect(() => parse("-f x --isolate -w ./t")).toThrow(/--isolate cannot be combined/);
    });

    it("does not know the flags that frida doesn't have", () => {
      for (const flag of ["-a", "--platform", "--suspended", "--no-exit-monitor"]) {
        expect(() => parse(`${flag} -f x ./t`)).toThrow(/Unknown option/);
      }
    });
  });
});

describe("frida's option formats", () => {
  it("parses typed options", () => {
    expect(parseTypedOption("uid=(int)42")).toEqual(["uid", 42]);
    expect(parseTypedOption("x=(string)a=b")).toEqual(["x", "a=b"]);
    expect(parseTypedOption("on=(bool)true")).toEqual(["on", true]);
    expect(parseTypedOption("on=(bool)false")).toEqual(["on", false]);
    expect(() => parseTypedOption("uid=42")).toThrow(/expected name=\(type\)value/);
    expect(() => parseTypedOption("uid=(int)x")).toThrow(/not an int/);
    expect(parseTypedOption("n=(int)-7")).toEqual(["n", -7]);
    for (const raw of ["0x10", "1e3", "1.0", " 1", "9007199254740993"]) {
      expect(() => parseTypedOption(`uid=(int)${raw}`)).toThrow(/not an int/);
    }
  });

  it("parses env entries", () => {
    expect(parseEnvEntry("A=1=2")).toEqual(["A", "1=2"]);
    expect(() => parseEnvEntry("A")).toThrow(CliError);
  });

  it("splits like a shell", () => {
    expect(shellSplit(` a  'b c' "d \\"e\\"" f\\ g `)).toEqual(["a", "b c", 'd "e"', "f g"]);
    expect(shellSplit("")).toEqual([]);
    expect(() => shellSplit("'a")).toThrow(/Unbalanced quote/);
  });
});
