import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cp, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

export function getProjectRoot(): string {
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

/**
 * The script of the frida-compile that frida-test depends on. Never the project's own, nor one `npx` would download: the
 * project under test (which may not be trusted) must not choose what runs on the host. Run with Node.js directly, so no
 * shell parses the paths passed to it.
 */
function getFridaCompileCli(): string {
  const require = createRequire(import.meta.url);
  let manifestPath: string;
  try {
    manifestPath = require.resolve("frida-compile/package.json");
  } catch (error) {
    throw new Error("frida-compile, a dependency of frida-test, is not installed: reinstall frida-test.", { cause: error });
  }
  const { bin } = JSON.parse(readFileSync(manifestPath, "utf8")) as { bin?: string | Record<string, string> };
  const script = typeof bin === "string" ? bin : bin?.["frida-compile"];
  if (script === undefined) throw new Error(`frida-compile's ${manifestPath} names no frida-compile script.`);
  return path.join(path.dirname(manifestPath), script);
}

/**
 * A directory of the project that frida-test writes into, created if missing. The project may not be trusted, so one
 * that is a symbolic link (or not a directory) is refused: writing through it would write wherever it points.
 */
async function ensureProjectDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  const stats = await lstat(dir);
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new Error(`"${dir}" is a symbolic link or not a directory; frida-test does not write through it. Remove it and run again.`);
  }
}

async function createWorkDir(projectRoot: string): Promise<string> {
  const workdirRoot = path.join(projectRoot, ".frida-test-cache");
  await ensureProjectDir(workdirRoot);

  // Bundles are not cached (a cache in the project could hold a bundle other than the tests' source); remove the cache
  // of older versions. rm() removes a symbolic link itself, not what it points to.
  await rm(path.join(workdirRoot, "bundles"), { recursive: true, force: true });

  // "wx" fails on anything already there, a symbolic link included, rather than writing through it.
  await writeFile(path.join(workdirRoot, ".gitignore"), "*\n", { encoding: "utf8", flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });

  // mkdtemp creates a new directory with a random name, so nothing in the project can be in its place.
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

export interface CompileFailure {
  entrypointPath: string;
  testSuitePaths: string[];
  /** What frida-compile printed, stdout and stderr. */
  output: string;
  status: number | null;
  signal: NodeJS.Signals | null;
  /** Set when frida-compile could not be started at all. */
  error?: Error;
}

/**
 * The error of a failed frida-compile run. A Frida binding built without its compiler backend (frida-core's
 * `compiler_backend` option, which is silently disabled when the build finds no Go >= 1.26) fails with only "Compiler
 * backend disabled at build-time", which says nothing about what to do; that case is explained.
 */
export function describeCompileFailure(failure: CompileFailure): string {
  if (failure.output.includes("Compiler backend disabled")) {
    return (
      "frida-compile can't compile the test agent: the installed Frida binding (frida_binding.node of the frida package) " +
      "was built without its compiler backend, which frida-compile needs. A Frida built from source has it only if Go >= 1.26 " +
      "was found at build time: rebuild it with Go >= 1.26 (and -Dfrida-core:compiler_backend=enabled, so a missing Go " +
      "fails the build), or install a released frida from npm."
    );
  }
  const how =
    failure.error !== undefined
      ? `could not be started: ${failure.error.message}`
      : failure.signal !== null
        ? `was killed by ${failure.signal}`
        : `exited with code ${failure.status}`;
  const details = failure.output.trim() === "" ? "it printed nothing" : "see its output above";
  return `frida-compile failed for entrypoint "${failure.entrypointPath}" with suites [${failure.testSuitePaths.join(", ")}]: it ${how} (${details})`;
}

/**
 * Compiles the agent runtime and `testSuitePaths` into one Frida agent bundle and returns it. Every call compiles
 * afresh, in a new temporary workdir under the project's `.frida-test-cache/` that is removed afterwards (kept with
 * `keep`): nothing of one run is reused by the next.
 */
export async function bundleAgent(testSuitePaths: string[], options: BundleAgentOptions = {}): Promise<string> {
  const { keep = false } = options;

  if (testSuitePaths.length === 0) {
    throw new Error("bundleAgent requires at least one test suite path.");
  }

  const projectRoot = getProjectRoot();
  const agentRuntimeSrcDir = getAgentRuntimeSrcDir();
  const fridaCompileCli = getFridaCompileCli();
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

    // Captured rather than inherited, so the error below can tell why it failed, and printed to stderr once it ends, where
    // it stays out of stdout's ndjson records (--reporter ndjson) and of a bundle printed by frida-test-compile.
    const result = spawnSync(process.execPath, [fridaCompileCli, entrypointPath, "-o", outfilePath], {
      cwd: workDir,
      shell: false,
      stdio: ["inherit", "pipe", "pipe"],
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
    if (output !== "") process.stderr.write(output.endsWith("\n") ? output : `${output}\n`);
    if (result.error !== undefined || result.status !== 0) {
      throw new Error(
        describeCompileFailure({ entrypointPath, testSuitePaths, output, status: result.status, signal: result.signal, error: result.error }),
        {
          cause: result.error,
        },
      );
    }

    logger.info(`Agent bundle successfully created and saved at ${outfilePath}.`);

    return await readFile(outfilePath, "utf8");
  } finally {
    if (!keep) {
      logger.info(`Cleaning up workdir.`);
      await deleteWorkDir(workDir);
    }
  }
}
