/// <reference types="frida-gum" />
import type { AgentMessage, RunOptions, RunSummary } from "frida-test/protocol.js";
import "./javaBridgeWorkarounds.js";
import "./globals.js";
import "./matchers.js";
import { registry, runTests } from "./registry.js";

/// IMPORT TESTS SUITES ///

function emit(message: AgentMessage): void {
  send(message);
}

let running: Promise<RunSummary> | null = null;

// The code under test can set exports of its own while the test files load.
rpc.exports = {
  ...rpc.exports,
  runTests(verbose: boolean = false, options: RunOptions = {}): Promise<RunSummary> {
    running ??= runTests(registry, emit, verbose, options).then((summary) => {
      emit({ type: "run-finished" });
      return summary;
    });
    return running;
  },
};

emit({ type: "agent-ready" });
