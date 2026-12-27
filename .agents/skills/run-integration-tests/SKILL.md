---
name: run-integration-tests
description: >-
  Compile, run, and debug frida-test suites on Android USB/emulator targets,
  remote frida-server instances, devcontainer host bridges, or offline bundles.
  Use this skill when executing tests/integration/suites/ or troubleshooting target
  connection, bundling, or runtime errors.
---

# Running and Debugging `frida-test` Target Suites

Executing `frida-test` suites requires building the host CLI (`npm run build`) and connecting to a Frida-capable target, or using `frida-test-compile` when no target device is available.

Device runs are the slowest checks: start them in the background and go on with work that doesn't depend on them, but never two runs on the same device, and no `npm run build` or `npm run check` during a run (see "Run in Parallel, Don't Block" in `AGENTS.md`).

**Run a finished change on all devices** (`node scripts/devices.mjs test -a`): the Android emulators, the iOS Simulator and the iPhone, not only one emulator. Architectures, Android versions and the two runtimes differ. The user may be using a device, so say which devices a long run takes, and name each device that wasn't reachable.

## 1. Build the Host CLI First

`bin/frida-test.js` and `bin/frida-test-compile.js` load compiled modules from `dist/host/`. Always build after editing `src/host/`:

```sh
npm run build
```

## 2. Offline Bundle & Type Verification (No Device Required)

When no Android device or `frida-server` is running, compile the agent bundle with all `*.test.ts` suites directly:

```sh
node ./bin/frida-test-compile.js ./tests/integration/suites -o /tmp/frida-test-agent.js
```

This runs `src/host/collector.ts` and `src/host/bundler.ts` end-to-end and type checks the suites. The agent runtime is type checked by `npm run check -- typecheck-agent`.

## 3. Running Against a Target

### The Devices of `frida-test-devices.yaml`

`node scripts/devices.mjs list` shows the devices of the gitignored `frida-test-devices.yaml` (format: `frida-test-devices.yaml.example`) and whether they are reachable. `node scripts/devices.mjs test -a` builds the host and runs the suites on all of them at the same time, on QuickJS and on V8, and prints the output of each device when it is done; `-d <name>` selects one, `--cli` adds the CLI checks on Android, and what follows `--` goes to `frida-test`. An Android entry runs as `ADB_SERVER_SOCKET=tcp:<adb> frida-test -D <serial> -f com.android.settings`. An iOS entry runs as `frida-test -H <gadget>:27042 -n Gadget`, after the script restarted the target app (`org.frida-test.target`, or `$FRIDA_TEST_APP`) through the WebDriverAgent on port 8100 of that host; the app is the one of `tests/target-apps/ios/`, built on a Mac with `make build GADGET=1 GADGET_ADDRESS=0.0.0.0 && make install GADGET=1` (with `PLATFORM=device` on both for an iPhone). Through Gadget the suites run on QuickJS only: V8 can't run in it on iOS.

### Devcontainer Host Bridge (`ADB_SERVER_SOCKET`)

In the devcontainer, `adb` runs on the **host machine**, managed on the host via `.devcontainer/host-services.sh {status|start|stop|restart|check}` (run automatically with `start` on container startup, which checks host requirements and warns if `adb` or `socat` on Linux is missing). The container reaches it via:

- `ADB_SERVER_SOCKET=tcp:host.docker.internal:5037` (used automatically by `adb`)

### Android Device or Emulator (USB / `adb`)

Ensure `frida-server` is running as root on the device/emulator (see `.github/scripts/android/prep-device.sh` and `.github/scripts/android/install-frida-server.sh` for CI reference), then run:

```sh
npm run test:integration:android
```

Or target a specific app/suite directly:

```sh
node ./bin/frida-test.js -U -f com.android.settings ./tests/integration/suites/basicMatcher.test.ts
```

### Target & Device Flag Constraints

- Specify **at most one** primary device flag: `-D <id>`, `-U` (USB), `-R` (default remote), or `-H <host>` (defaults to local device when omitted).
- Remote auth/TLS flags (`--certificate`, `--origin`, `--token`, `--keepalive-interval`) cannot be combined with `-D` or `-U`.
- Specify **exactly one** target flag: `-f <file>` (spawn), `-F` (frontmost app), `-n <name>` (process name), `-N <id>` (running app identifier), or `-p <pid>` (PID > 0).

## 4. Troubleshooting & Diagnostics

- **Inspect generated bundle & scratch `tsconfig.json` (`-k` / `--keep-bundle`)**:
  Pass `-k` to retain the temporary workdir inside `.frida-test-cache/<tmp>/`, which contains the rewritten `agentRuntime.ts` (with suite imports), generated `tsconfig.json`, and `agentRuntime.bundle.js`.
- **Enable lifecycle logs (`-v` / `--verbose`)**:
  Without `-v`, `logger.info` suppresses `[i]` host progress messages. Re-run failing suites with `-v` to trace bundling and session lifecycle steps.
- **App initialization race on spawn (`-d` / `--delay`)**:
  When spawning (`-f`), `TestRunner` loads the script, resumes the process, and waits `--delay <seconds>` before invoking `rpc.exports.runTests`. Increase `-d` if suites depend on classes or native libraries loaded after startup.
- **Export structured results (`-o` / `--output`)**:
  Pass `-o test-results.json` to write the `RunSummary` JSON report for inspection.
- **Cannot connect or cannot spawn:** check each layer in order:

  ```sh
  node scripts/devices.mjs list                # 0. the devices of frida-test-devices.yaml and whether they are reachable
  adb devices                                  # 1. device listed as "device" (not "offline"/"unauthorized")
  adb shell 'ps -A | grep -i frida'            # 2. frida-server runs (the binary may carry a version suffix)
  frida-ps -U | head -3                        # 3. the host's frida can talk to it (lists processes)
  frida --version                              # 4. compare with the server's version:
  adb shell 'for f in /data/local/tmp/frida-server*; do $f --version; done'
  adb shell pidof com.android.settings         # 5. target running, only needed to attach (-n/-N/-p), not to spawn (-f)
  ```

  A frida-server of another major version can't talk to the host. frida-server doesn't survive a restart of the emulator. If no device is listed, stop and tell the user: the emulator and the services of the host can't be started from inside the container.

- **`Fatal error: unable to find module 'libopenjdkjvmti.so'` after tests that use Java passed**, rarely, right after a spawn: an upstream bug in frida-java-bridge's JVMTI loading (<https://github.com/frida-packages/frida-java-bridge/pull/427>), not a failure of the tests. Run again. `src/agent-runtime/javaBridgeWorkarounds.ts` works around the `access violation accessing 0x0` of the same code.
