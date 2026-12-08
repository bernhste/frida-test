import type { AgentMessage, HostMessage } from "frida-test/protocol.js";
import { fn, type AnyFn, type Mock } from "./mock.js";
import { spyOn } from "./spy.js";

// Declared locally so consumers of globals.d.ts don't need @types/frida-gum installed.
declare function send(message: unknown): void;
declare function recv(type: string, callback: (message: unknown) => void): unknown;

export interface FridaTest {
  fn(impl?: AnyFn): Mock;
  spyOn<T extends object, K extends keyof T>(target: T, key: K): Mock;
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
