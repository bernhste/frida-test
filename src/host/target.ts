import type { Cancellable, Device, SpawnOptions, Stdio } from "frida";
import { logger } from "./logger.js";
import { UNLIMITED_START, type StartGuard } from "./start-limit.js";

export interface Target {
  pid: number;
  wasSpawned: boolean;
}
export type TargetDef = { file: string } | { frontmost: true } | { name: string } | { identifier: string } | { pid: number };

export interface SpawnSettings {
  stdio?: "inherit" | "pipe";
  env?: Record<string, string>;
  aux?: Record<string, string | boolean | number>;
}

function toSpawnOptions(settings: SpawnSettings): SpawnOptions | undefined {
  const options: SpawnOptions = { ...settings.aux };
  if (settings.stdio !== undefined) options.stdio = settings.stdio as Stdio;
  if (settings.env !== undefined && Object.keys(settings.env).length > 0) options.env = settings.env;
  return Object.keys(options).length > 0 ? options : undefined;
}

export async function resolveTarget(
  device: Device,
  targetDef: TargetDef,
  spawn: SpawnSettings = {},
  start: StartGuard = UNLIMITED_START,
  releaseSpawned: (pid: number) => Promise<unknown> = (pid) => device.kill(pid),
): Promise<Target> {
  const findingTarget = "Looking for the target";
  if ("file" in targetDef) {
    const file = targetDef.file.trim();
    if (!file) throw new Error("Target file/program must not be empty");
    const options = toSpawnOptions(spawn);
    const spawnTarget = async (cancellable?: Cancellable): Promise<number> => {
      logger.info(`Spawning ${file}...`);
      const pid = await device.spawn(file, options, cancellable);
      logger.info(`Spawned ${file} (pid ${pid})`);
      return pid;
    };
    const pid = await start.run(`Spawning ${file}`, spawnTarget, releaseSpawned);
    return { pid, wasSpawned: true };
  }

  if ("pid" in targetDef) {
    return { pid: targetDef.pid, wasSpawned: false };
  }

  if ("frontmost" in targetDef) {
    const app = await start.run(findingTarget, (cancellable) => device.getFrontmostApplication(undefined, cancellable));
    if (!app) {
      throw new Error(`No frontmost application on ${device.name}`);
    }
    return { pid: app.pid, wasSpawned: false };
  }

  if ("name" in targetDef) {
    const targetName = targetDef.name.trim();
    if (!targetName) throw new Error("Target process name must not be empty");
    const process = await start.run(findingTarget, (cancellable) => device.getProcess(targetName, undefined, cancellable));
    return { pid: process.pid, wasSpawned: false };
  }

  const identifier = targetDef.identifier.trim();
  if (!identifier) throw new Error("Target identifier must not be empty");

  const needle = identifier.toLowerCase();
  const apps = await start.run(findingTarget, (cancellable) => device.enumerateApplications(undefined, cancellable));
  const matching = apps.filter((a) => a.identifier.toLowerCase() === needle);
  if (matching.length > 1) {
    throw new Error(`Ambiguous identifier; it matches: ${matching.map((a) => `${a.identifier} (pid: ${a.pid})`).join(", ")}`);
  }
  if (matching.length === 0 || !matching[0].pid) {
    throw new Error(`Unable to find process with identifier '${identifier}'`);
  }
  return { pid: matching[0].pid, wasSpawned: false };
}
