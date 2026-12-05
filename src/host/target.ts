import type { Device, SpawnOptions, Stdio } from "frida";

export interface Target {
  pid: number;
  wasSpawned: boolean;
}
export type TargetDef = { file: string } | { frontmost: true } | { name: string } | { identifier: string } | { pid: number };

/** frida's spawn options: `--stdio`, `--env` and `--aux`. */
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

/** Resolves `targetDef` on `device` the way frida's CLI does, spawning with `spawn` for -f. */
export async function resolveTarget(device: Device, targetDef: TargetDef, spawn: SpawnSettings = {}): Promise<Target> {
  // Spawn target binary or app (-f, --file)
  if ("file" in targetDef) {
    const file = targetDef.file.trim();
    if (!file) throw new Error("Target file/program must not be empty");
    const options = toSpawnOptions(spawn);
    const pid = options === undefined ? await device.spawn(file) : await device.spawn(file, options);
    return { pid, wasSpawned: true };
  }

  // Attach by PID (-p, --attach-pid)
  if ("pid" in targetDef) {
    return { pid: targetDef.pid, wasSpawned: false };
  }

  // Attach to frontmost application (-F, --attach-frontmost)
  if ("frontmost" in targetDef) {
    const app = await device.getFrontmostApplication();
    if (!app) {
      throw new Error(`No frontmost application on ${device.name}`);
    }
    return { pid: app.pid, wasSpawned: false };
  }

  // Attach by process name (-n, --attach-name): a case-insensitive glob, like frida's
  if ("name" in targetDef) {
    const targetName = targetDef.name.trim();
    if (!targetName) throw new Error("Target process name must not be empty");
    const process = await device.getProcess(targetName);
    return { pid: process.pid, wasSpawned: false };
  }

  // Attach to running application by identifier (-N, --attach-identifier), case-insensitive like frida's
  const identifier = targetDef.identifier.trim();
  if (!identifier) throw new Error("Target identifier must not be empty");

  const needle = identifier.toLowerCase();
  const matching = (await device.enumerateApplications()).filter((a) => a.identifier.toLowerCase() === needle);
  if (matching.length > 1) {
    throw new Error(`Ambiguous identifier; it matches: ${matching.map((a) => `${a.identifier} (pid: ${a.pid})`).join(", ")}`);
  }
  if (matching.length === 0 || !matching[0].pid) {
    throw new Error(`Unable to find process with identifier '${identifier}'`);
  }
  return { pid: matching[0].pid, wasSpawned: false };
}
