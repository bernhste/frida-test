import { createHash, type Hash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { logger } from "./logger.js";

const IMPORT_MARKER = "/// IMPORT TESTS SUITES ///";
const AGENT_ENTRYPOINT_FILENAME = "agentRuntime.ts";
const AGENT_ENTRYPOINT_BASENAME = path.parse(AGENT_ENTRYPOINT_FILENAME).name;
const AGENT_BUNDLE_FILENAME = `${AGENT_ENTRYPOINT_BASENAME}.bundle.js`;

export interface BundleAgentOptions {
  /** Keep the temporary workdir (rewritten agentRuntime.ts, scratch tsconfig, bundle) under .frida-test-cache/. */
  keep?: boolean;
  /** Skip the content-addressed bundle cache and always recompile. */
  noCache?: boolean;
}

function findPackageRoot(startDir: string): string | undefined {
  let dir = startDir;
  while (true) {
    if (existsSync(path.join(dir, "package.json"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function getProjectRoot(): string {
  const startDir = process.cwd();
  return findPackageRoot(startDir) ?? startDir;
}

function getPackageRoot(): string {
  const startDir = path.dirname(fileURLToPath(import.meta.url));
  const root = findPackageRoot(startDir);
  if (!root) {
    throw new Error("Could not locate frida-test's own package.json.");
  }
  return root;
}

function getAgentRuntimeSrcDir(): string {
  const dir = path.join(getPackageRoot(), "src", "agent-runtime");
  if (!existsSync(dir)) {
    throw new Error(`Agent runtime source directory not found at "${dir}".`);
  }
  return dir;
}

function getFridaCompileBin(projectRoot: string): { path: string; useLocal: boolean } {
  const binName = process.platform === "win32" ? "frida-compile.cmd" : "frida-compile";
  const localBin = path.join(projectRoot, "node_modules", ".bin", binName);
  return existsSync(localBin) ? { path: localBin, useLocal: true } : { path: "npx", useLocal: false };
}

async function createWorkDir(projectRoot: string): Promise<string> {
  const workdirRoot = path.join(projectRoot, ".frida-test-cache");
  await mkdir(workdirRoot, { recursive: true });

  const gitignorePath = path.join(workdirRoot, ".gitignore");
  if (!existsSync(gitignorePath)) {
    await writeFile(gitignorePath, "*\n", "utf8");
  }

  const workdir = await mkdtemp(workdirRoot + path.sep);
  logger.info(`Temporary workdir created at ${workdir}`);

  return workdir;
}

async function deleteWorkDir(workDir: string): Promise<void> {
  try {
    return await rm(workDir, { recursive: true, force: true });
  } catch (err) {
    logger.warn(`Failed to remove temporary work dir "${workDir}": ${(err as Error).message}`);
  }
}

async function hashDirectoryInto(dir: string, hash: Hash): Promise<void> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const filePaths = entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();

  for (const filePath of filePaths) {
    hash.update(path.relative(dir, filePath).replace(/\\/g, "/"));
    hash.update(await readFile(filePath));
  }
}

async function getFridaCompileVersion(projectRoot: string): Promise<string> {
  try {
    const pkgPath = path.join(projectRoot, "node_modules", "frida-compile", "package.json");
    const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as { version?: string };
    return pkg.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Selects the cache entry for an agent runtime, tsconfig and set of test suites. The entry is only used if every
 * other file that went into its bundle is unchanged as well (see `readBundleManifest`).
 */
async function computeCacheKey(testSuitePaths: string[], agentRuntimeSrcDir: string, projectRoot: string): Promise<string> {
  const hash = createHash("sha256");
  hash.update(await getFridaCompileVersion(projectRoot));
  hash.update(process.version);

  await hashDirectoryInto(agentRuntimeSrcDir, hash);

  const tsconfigPath = path.join(projectRoot, "tsconfig.json");
  if (existsSync(tsconfigPath)) {
    hash.update("tsconfig.json");
    hash.update(await readFile(tsconfigPath));
  }

  for (const suitePath of [...testSuitePaths].sort()) {
    hash.update(path.resolve(suitePath));
    hash.update(await readFile(suitePath));
  }

  return hash.digest("hex");
}

/** A source file that went into a cached bundle, with the SHA-256 of its content. */
export interface ManifestEntry {
  path: string;
  sha256: string;
}

async function hashFile(filePath: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(filePath))
    .digest("hex");
}

/**
 * Splits a Frida bundle into its modules. The bundle starts with a header: a `📦` line, one `<size> <name>` line per
 * module (size in bytes), and a `✄` line. The modules follow in that order, separated by `\n✄\n`.
 */
export function parseFridaBundle(bundle: string): Map<string, string> | undefined {
  const data = Buffer.from(bundle, "utf8");
  const headerStart = Buffer.from("📦\n", "utf8");
  if (!data.subarray(0, headerStart.length).equals(headerStart)) return undefined;

  const headerEnd = data.indexOf("\n✄\n", 0, "utf8");
  if (headerEnd === -1) return undefined;
  const lines = data.subarray(headerStart.length, headerEnd).toString("utf8").split("\n");

  const modules = new Map<string, string>();
  const separatorLength = Buffer.byteLength("\n✄\n");
  let offset = headerEnd + separatorLength;
  for (const [i, line] of lines.entries()) {
    const match = /^(\d+) (.+)$/.exec(line);
    if (!match) return undefined;
    const size = Number(match[1]);
    if (offset + size > data.length) return undefined;
    modules.set(match[2], data.subarray(offset, offset + size).toString("utf8"));
    offset += size + (i < lines.length - 1 ? separatorLength : 0);
  }
  return modules;
}

/**
 * Lists the source files frida-compile bundled, from the `sources` of the source map it embeds in the bundle. Those are
 * relative to a base directory that depends on the tsconfig, so the base is found from the entrypoint's own entry.
 * Returns undefined if the bundle has no usable source map.
 */
export function listBundleSources(bundle: string, entrypointPath: string): string[] | undefined {
  const modules = parseFridaBundle(bundle);
  if (modules === undefined) return undefined;

  const mapSources: string[] = [];
  for (const [name, content] of modules) {
    if (!name.endsWith(".map")) continue;
    try {
      const map = JSON.parse(content) as { sources?: unknown; sourceRoot?: unknown };
      if (!Array.isArray(map.sources)) return undefined;
      const root = typeof map.sourceRoot === "string" ? map.sourceRoot : "";
      for (const source of map.sources) {
        if (typeof source === "string") mapSources.push(root ? path.posix.join(root, source) : source);
      }
    } catch {
      return undefined;
    }
  }
  if (mapSources.length === 0) return undefined;

  let base = findSourceBase(mapSources, entrypointPath);
  if (base === undefined && existsSync(entrypointPath)) {
    // frida-compile may see the real path, e.g. /private/tmp for /tmp on macOS.
    base = findSourceBase(mapSources, realpathSync(entrypointPath));
  }
  if (base === undefined) return undefined;
  return [...new Set(mapSources.map((source) => path.resolve(base, source)))];
}

/** A directory that `source` is relative to, given that it names the file at `absolutePath`. */
function baseDirFor(source: string, absolutePath: string): string | undefined {
  const segments = source.split("/");
  let ups = 0;
  while (segments[ups] === "..") ups++;
  const rest = segments.slice(ups).filter((s) => s !== "." && s !== "");
  const target = absolutePath.split(path.sep);
  const tail = target.slice(target.length - rest.length);
  if (rest.length === 0 || rest.length > target.length || tail.join("/") !== rest.join("/")) return undefined;
  // Only the depth below this ancestor matters to path.resolve(), not the names.
  const ancestor = target.slice(0, target.length - rest.length).join(path.sep) || path.sep;
  return path.join(ancestor, ...Array<string>(ups).fill("_"));
}

function findSourceBase(sources: string[], entrypointPath: string): string | undefined {
  const entryName = path.basename(entrypointPath);
  for (const source of sources) {
    if (path.posix.basename(source) !== entryName) continue;
    const base = baseDirFor(source, entrypointPath);
    if (base !== undefined && path.resolve(base, source) === entrypointPath) return base;
  }
  return undefined;
}

/**
 * The manifest of a fresh bundle: every source file outside `workDir` (whose copy of the agent runtime the cache key
 * already covers) with its hash. Undefined if the sources can't be determined, so the bundle must not be cached.
 */
async function buildBundleManifest(bundle: string, entrypointPath: string, workDir: string): Promise<ManifestEntry[] | undefined> {
  const sources = listBundleSources(bundle, entrypointPath);
  if (sources === undefined) return undefined;
  const entries: ManifestEntry[] = [];
  for (const source of sources.sort()) {
    if (isInside(workDir, source) || (existsSync(workDir) && isInside(realpathSync(workDir), source))) continue;
    if (!existsSync(source)) {
      logger.info(`Bundle source ${source} is not a file; not tracking it in the bundle cache.`);
      continue;
    }
    entries.push({ path: source, sha256: await hashFile(source) });
  }
  return entries;
}

function isInside(dir: string, file: string): boolean {
  const relative = path.relative(dir, file);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/** Whether every file of a cache entry's manifest still exists with the same content. */
async function isManifestCurrent(manifestPath: string): Promise<boolean> {
  let entries: ManifestEntry[];
  try {
    entries = (JSON.parse(await readFile(manifestPath, "utf8")) as { files: ManifestEntry[] }).files;
    if (!Array.isArray(entries)) return false;
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (!existsSync(entry.path) || (await hashFile(entry.path)) !== entry.sha256) {
      logger.info(`Cached agent bundle is out of date: ${entry.path} changed.`);
      return false;
    }
  }
  return true;
}

async function prepareTypeCheckConfig(projectRoot: string, workDir: string): Promise<void> {
  const realTsconfigPath = path.join(projectRoot, "tsconfig.json");
  if (!existsSync(realTsconfigPath)) return;

  const scratchConfig = {
    extends: realTsconfigPath.replace(/\\/g, "/"),
    compilerOptions: {
      rootDir: projectRoot.replace(/\\/g, "/"),
    },
    include: [],
    exclude: [],
  };

  await writeFile(path.join(workDir, "tsconfig.json"), JSON.stringify(scratchConfig, null, 2), "utf8");
}

export async function bundleAgent(testSuitePaths: string[], options: BundleAgentOptions = {}): Promise<string> {
  const { keep = false, noCache = false } = options;

  if (testSuitePaths.length === 0) {
    throw new Error("bundleAgent requires at least one test suite path.");
  }

  const projectRoot = getProjectRoot();
  const agentRuntimeSrcDir = getAgentRuntimeSrcDir();

  // `keep` bypasses the cache lookup too: a cache hit skips creating a workdir entirely, which
  // would leave nothing for `-k`/`--keep` to preserve for inspection.
  const cacheDir = path.join(projectRoot, ".frida-test-cache", "bundles");
  const cacheKey = await computeCacheKey(testSuitePaths, agentRuntimeSrcDir, projectRoot);
  const cachedBundlePath = path.join(cacheDir, `${cacheKey}.js`);
  const manifestPath = path.join(cacheDir, `${cacheKey}.json`);

  if (!keep && !noCache && existsSync(cachedBundlePath) && (await isManifestCurrent(manifestPath))) {
    logger.info(`Using cached agent bundle (${cacheKey.slice(0, 12)}).`);
    return await readFile(cachedBundlePath, "utf8");
  }

  const workDir = await createWorkDir(projectRoot);

  try {
    logger.info(`Agent runtime found in ${agentRuntimeSrcDir}`);
    await cp(agentRuntimeSrcDir, workDir, { recursive: true });

    const entrypointPath = path.join(workDir, AGENT_ENTRYPOINT_FILENAME);

    const agentSource = await readFile(entrypointPath, "utf8");
    if (!agentSource.includes(IMPORT_MARKER)) {
      throw new Error(`Marker "${IMPORT_MARKER}" not found in ${entrypointPath}`);
    }

    const importStatements = testSuitePaths
      .map((suitePath) => {
        const absolute = path.resolve(suitePath).replace(/\\/g, "/");
        const specifier = absolute.replace(/\.tsx?$/, "");
        return `import ${JSON.stringify(specifier)};`;
      })
      .join("\n");

    await writeFile(entrypointPath, agentSource.replace(IMPORT_MARKER, importStatements), "utf8");

    await prepareTypeCheckConfig(projectRoot, workDir);

    const outfilePath = path.join(workDir, AGENT_BUNDLE_FILENAME);
    const fridaCompile = getFridaCompileBin(projectRoot);

    const args = fridaCompile.useLocal ? [entrypointPath, "-o", outfilePath] : ["frida-compile", entrypointPath, "-o", outfilePath];

    try {
      execFileSync(fridaCompile.path, args, {
        cwd: workDir,
        shell: process.platform === "win32",
        stdio: "inherit",
      });
    } catch (err) {
      throw new Error(
        `frida-compile failed for entrypoint "${entrypointPath}" with suites [${testSuitePaths.join(", ")}] (see compiler output above for details)`,
        { cause: err },
      );
    }

    logger.info(`Agent bundle successfully created and saved at ${outfilePath}.`);

    const bundle = await readFile(outfilePath, "utf8");

    const manifest = await buildBundleManifest(bundle, entrypointPath, workDir);
    await mkdir(cacheDir, { recursive: true });
    if (manifest === undefined) {
      logger.warn("Could not list the source files of the agent bundle (no source map in it); it is not cached.");
      await rm(cachedBundlePath, { force: true });
      await rm(manifestPath, { force: true });
    } else {
      // The manifest is written last: an entry without one is never used.
      await rm(manifestPath, { force: true });
      await writeFile(cachedBundlePath, bundle, "utf8");
      await writeFile(manifestPath, JSON.stringify({ files: manifest }, null, 2), "utf8");
    }

    return bundle;
  } finally {
    if (!keep) {
      logger.info(`Cleaning up workdir.`);
      await deleteWorkDir(workDir);
    }
  }
}
