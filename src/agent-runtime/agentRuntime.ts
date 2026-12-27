/// <reference types="frida-gum" />
import type { AgentMessage, RunOptions, RunSummary } from "frida-test/protocol.js";
import "./javaBridgeWorkarounds.js";
import "./globals.js";
import { Java as javaBridge } from "./javaBridge.js";
import "./matchers.js";
import { registry, runTests } from "./registry.js";

declare const console: { warn(message: string): void };

/// IMPORT TESTS SUITES ///

function emit(message: AgentMessage): void {
  send(message);
}

const APP_READY_LIMIT_MS = 10_000;

// A callback of Java.perform() runs once the app has a class loader. Frida's bridge runs them in the order of the calls,
// so those of the test files have run by then too.
function appIsReady(): Promise<void> {
  const java = javaBridge;
  if (!java?.available) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      console.warn(`The app wasn't ready for Java code after ${APP_READY_LIMIT_MS / 1000} seconds: running the tests anyway.`);
      resolve();
    }, APP_READY_LIMIT_MS);
    const start = (): void => {
      clearTimeout(timer);
      resolve();
    };
    try {
      java.perform(start);
    } catch {
      // A test that uses Java gets the same error, and can tell it.
      start();
    }
  });
}

let running: Promise<RunSummary> | null = null;

async function run(verbose: boolean, options: RunOptions): Promise<RunSummary> {
  if (options.waitForApp === true) await appIsReady();
  const summary = await runTests(registry, emit, verbose, options);
  emit({ type: "run-finished" });
  return summary;
}

// The code under test can set exports of its own while the test files load. Frida would wait for its dispose() at the end of the run.
const { dispose: _dispose, ...ownExports } = rpc.exports;

rpc.exports = {
  ...ownExports,
  runTests(verbose: boolean = false, options: RunOptions = {}): Promise<RunSummary> {
    running ??= run(verbose, options);
    return running;
  },
};

emit({ type: "agent-ready" });
