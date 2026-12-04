import { createHash, type Hash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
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

// Content-addressed so an unchanged agent runtime, tsconfig, and set of test suites can skip
// frida-compile entirely. Doesn't follow test suites' own imports, so a change to a shared helper
// module they import (without touching the suite files themselves) won't invalidate the cache.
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

  if (!keep && !noCache && existsSync(cachedBundlePath)) {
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

    await mkdir(cacheDir, { recursive: true });
    await writeFile(cachedBundlePath, bundle, "utf8");

    return bundle;
  } finally {
    if (!keep) {
      logger.info(`Cleaning up workdir.`);
      await deleteWorkDir(workDir);
    }
  }
}
