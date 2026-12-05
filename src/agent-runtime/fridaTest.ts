import type { AgentMessage, HostMessage } from "frida-test/protocol.js";
import { fn, type AnyFn, type Mock } from "./mock.js";
import { spyOn } from "./spy.js";

// Frida's GumJS globals, declared here so that a project's typecheck of the published types doesn't need frida-gum's.
declare function send(message: unknown): void;
declare function recv(type: string, callback: (message: unknown) => void): unknown;

export interface FridaTest {
  fn(implementation?: AnyFn): Mock;
  spyOn<T extends object, K extends keyof T>(target: T, key: K): Mock;
  /**
   * Resumes a target that `frida-test --pause` spawned and kept paused, and resolves once it runs. Resolves
   * right away when the target is already running (attached, spawned without `--pause`, or resumed before).
   */
  resume(): Promise<void>;
}

const RESUME_ACK: HostMessage["type"] = "resume-ack";
let pendingResume: Promise<void> | undefined;

function resume(): Promise<void> {
  pendingResume ??= new Promise<void>((resolve) => {
    recv(RESUME_ACK, () => {
      pendingResume = undefined;
      resolve();
    });
    const request: AgentMessage = { type: "resume-request" };
    send(request);
  });
  return pendingResume;
}

export const fridaTest: FridaTest = { fn, spyOn, resume };
