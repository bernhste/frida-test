import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { logger } from "./logger.js";
import { escapeControlCharsExceptColors } from "./sanitize.js";

const IMPORT_MARKER = "/// IMPORT TESTS SUITES ///";
const AGENT_ENTRYPOINT_FILENAME = "agentRuntime.ts";
const AGENT_ENTRYPOINT_BASENAME = path.parse(AGENT_ENTRYPOINT_FILENAME).name;
const AGENT_BUNDLE_FILENAME = `${AGENT_ENTRYPOINT_BASENAME}.bundle.js`;

export interface BundleAgentOptions {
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

export function getPackageRoot(): string {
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

// Resolve frida-test's own frida-compile dependency so untrusted projects cannot supply a custom compiler.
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

// Reject symlinks so an untrusted project cannot redirect writes outside .frida-test-cache/.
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

  // Clean up legacy bundle cache from older versions.
  await rm(path.join(workdirRoot, "bundles"), { recursive: true, force: true });

  // "wx" refuses to write through a pre-existing symlink.
  await writeFile(path.join(workdirRoot, ".gitignore"), "*\n", { encoding: "utf8", flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });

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

// The project's compiler options and types also apply to these files, which are only checked against frida-test's own.
async function disableTypeCheck(dir: string): Promise<void> {
  for (const name of await readdir(dir)) {
    const file = path.join(dir, name);
    await writeFile(file, `// @ts-nocheck\n${await readFile(file, "utf8")}`, "utf8");
  }
}

async function prepareTypeCheckConfig(projectRoot: string, workDir: string): Promise<void> {
  const realTsconfigPath = path.join(projectRoot, "tsconfig.json");
  if (!existsSync(realTsconfigPath)) return;

  const scratchConfig = {
    extends: realTsconfigPath.replace(/\\/g, "/"),
    compilerOptions: {
      rootDir: projectRoot.replace(/\\/g, "/"),
      // Null removes an inherited option: these describe the project's own build and stop frida-compile.
      composite: null,
      tsBuildInfoFile: null,
      sourceMap: null,
      inlineSources: null,
      sourceRoot: null,
      mapRoot: null,
      declarationMap: null,
      emitDeclarationOnly: null,
      isolatedDeclarations: null,
    },
    include: [],
    exclude: [],
  };

  await writeFile(path.join(workDir, "tsconfig.json"), JSON.stringify(scratchConfig, null, 2), "utf8");
}

export interface CompileFailure {
  entrypointPath: string;
  testSuitePaths: string[];
  output: string;
  status: number | null;
  signal: NodeJS.Signals | null;
  error?: Error;
}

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
    await disableTypeCheck(workDir);

    const entrypointPath = path.join(workDir, AGENT_ENTRYPOINT_FILENAME);

    const agentSource = await readFile(entrypointPath, "utf8");
    if (!agentSource.includes(IMPORT_MARKER)) {
      throw new Error(`Marker "${IMPORT_MARKER}" not found in ${entrypointPath}`);
    }

    const suiteFiles = testSuitePaths.map((suitePath) => path.resolve(suitePath).replace(/\\/g, "/"));
    const importStatements = [
      ...suiteFiles.map((file, i) => `import * as suite${i} from ${JSON.stringify(file)};`),
      // Used, so that the suites also stay in the bundle of a project whose package.json has "sideEffects": false.
      `export const suites: unknown[] = [${suiteFiles.map((_, i) => `suite${i}`).join(", ")}];`,
    ].join("\n");

    await writeFile(
      entrypointPath,
      agentSource.replace(IMPORT_MARKER, () => importStatements),
      "utf8",
    );

    // Keeps "type" and "sideEffects" of the project's package.json away from the runtime's files.
    await writeFile(path.join(workDir, "package.json"), JSON.stringify({ type: "module" }), "utf8");
    await prepareTypeCheckConfig(projectRoot, workDir);

    const outfilePath = path.join(workDir, AGENT_BUNDLE_FILENAME);

    // Pipe output to stderr so compiler messages don't pollute --reporter ndjson or stdout bundle output.
    const result = spawnSync(process.execPath, [fridaCompileCli, entrypointPath, "-o", outfilePath], {
      cwd: workDir,
      shell: false,
      stdio: ["inherit", "pipe", "pipe"],
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    const output = escapeControlCharsExceptColors(`${result.stdout ?? ""}${result.stderr ?? ""}`);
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
