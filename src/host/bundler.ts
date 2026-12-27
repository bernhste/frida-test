import { execFile } from "node:child_process";
import { type Dirent, existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { logger } from "./logger.js";
import { ModuleGraph, type StaticImport } from "./module-imports.js";
import { findProjectRoots, findUp, followLinks, isInside, readJson } from "./project-files.js";
import { escapeControlChars, escapeControlCharsExceptColors } from "./sanitize.js";

const IMPORT_MARKER = "/// IMPORT TESTS SUITES ///";
const AGENT_ENTRYPOINT_FILENAME = "agentRuntime.ts";
const AGENT_ENTRYPOINT_BASENAME = path.parse(AGENT_ENTRYPOINT_FILENAME).name;
const AGENT_BUNDLE_FILENAME = `${AGENT_ENTRYPOINT_BASENAME}.bundle.js`;
const JAVA_BRIDGE_PACKAGE = "frida-java-bridge";

export interface BundleAgentOptions {
  keep?: boolean;
  allowImportsFrom?: string[];
  printCompilerOutput?: (output: string) => void;
}

function findPackageRoot(startDir: string): string | undefined {
  return findUp(startDir, (dir) => existsSync(path.join(dir, "package.json")));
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
function getFridaCompileManifest(): string {
  const require = createRequire(import.meta.url);
  try {
    return require.resolve("frida-compile/package.json");
  } catch (error) {
    throw new Error("frida-compile, a dependency of frida-test, is not installed: reinstall frida-test.", { cause: error });
  }
}

function getFridaCompileCli(): string {
  const manifestPath = getFridaCompileManifest();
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

function toPosix(file: string): string {
  return file.replaceAll(path.sep, "/");
}

// The compiler puts "// <path>" in front of the code of each file, "/* <path> */" in CSS. Its source map isn't enough: a
// file with a source map of its own appears there under the names that this one gives.
function filesNamedInBundle(bundle: string, workDir: string): Set<string> {
  const files = new Set<string>();
  for (const [, inScript, inStyles] of bundle.matchAll(/^\s*(?:\/\/ (.+)|\/\* (.+) \*\/)$/gm)) {
    const name = inScript ?? inStyles;
    // An import of "./a.txt?x" or "./a.txt#x" embeds a.txt under the name with its suffix.
    const names = [name, ...[...name.matchAll(/[?#]/g)].map((suffix) => name.slice(0, suffix.index))];
    for (const file of names.map((candidate) => path.resolve(workDir, candidate))) {
      if (statSync(file, { throwIfNoEntry: false })?.isFile()) files.add(realpathSync(file));
    }
  }
  return files;
}

function existingRealPaths(files: string[]): string[] {
  return files.filter((file) => existsSync(file)).map((file) => realpathSync(file));
}

function allowedImportRoots(testSuitePaths: string[], workDir: string, allowImportsFrom: string[]): string[] {
  const cwd = realpathSync(process.cwd());
  const roots = findProjectRoots(cwd) ?? testSuitePaths.flatMap((file) => findProjectRoots(path.dirname(file)) ?? [cwd]);
  const nodeModules: string[] = [];
  // A node_modules inside the project can be a link of the repository to anywhere, so only those above are resolved.
  findUp(roots[0], (dir) => {
    if (!isInside(dir, roots)) nodeModules.push(path.join(dir, "node_modules"));
    return false;
  });
  const packageRoot = getPackageRoot();
  const ownFiles = [packageRoot, path.join(packageRoot, "node_modules"), path.dirname(getFridaCompileManifest())];
  return [...roots, workDir, ...existingRealPaths([...nodeModules, ...ownFiles]), ...allowImportsFrom];
}

function resolveAllowedDirs(dirs: string[]): string[] {
  return dirs.map((dir) => {
    if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`--allow-imports-from "${dir}" is not a folder`);
    return realpathSync(dir);
  });
}

function refuseFilesOutside(files: Iterable<string>, roots: string[]): void {
  const outside = [...new Set(files)].filter((file) => !isInside(file, roots)).sort();
  if (outside.length === 0) return;
  throw new Error(
    "The tests import files from outside the project, which would be copied to the target:\n" +
      outside.map((file) => `  ${escapeControlChars(file)}\n`).join("") +
      "If they may be copied, allow their folder with --allow-imports-from <dir>.",
  );
}

function entriesOf(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

// For p.hexpat, the compiler writes p.hexpat.d.ts next to it, also through a symbolic link.
function refuseLinkedPatternDeclarations(testSuitePaths: string[]): void {
  const checked = new Set<string>();
  for (const file of testSuitePaths) {
    const roots = findProjectRoots(path.dirname(file)) ?? [path.dirname(file)];
    const root = roots.at(-1)!;
    if (checked.has(root)) continue;
    checked.add(root);
    const search = (dir: string): void => {
      for (const entry of entriesOf(dir)) {
        const entryPath = path.join(dir, entry.name);
        if (entry.isDirectory() && entry.name !== ".git") search(entryPath);
        if (entry.isSymbolicLink() && /\.(?:hex)?pat\.d\.ts$/i.test(entry.name) && !isInside(followLinks(entryPath).target, roots)) {
          throw new Error(
            `"${escapeControlChars(entryPath)}" is a symbolic link that leads out of the project, and the compiler would write through it. Remove it.`,
          );
        }
      }
    };
    search(root);
  }
}

// The compiler drops an import without names of a file for which its package.json says that it has no side effects.
function canBeDropped(file: string): boolean {
  const packageRoot = findPackageRoot(path.dirname(file));
  const sideEffects = packageRoot === undefined ? undefined : readJson(path.join(packageRoot, "package.json"))?.sideEffects;
  return sideEffects === false || Array.isArray(sideEffects);
}

// The files that would run before each test file if no package.json had "sideEffects".
function findSetupFiles(graph: ModuleGraph, suiteFiles: string[], filesInBundle: Set<string>): string[][] {
  // An import of names is only known to run its file when the file, or one that it re-exports, is in the bundle.
  const isUsed = (file: string, seen = new Set<string>()): boolean => {
    if (filesInBundle.has(file)) return true;
    if (seen.has(file)) return false;
    seen.add(file);
    return graph.get(file).targets.some((target) => target.import.kind === "reexport" && target.file !== undefined && isUsed(target.file, seen));
  };
  const follows = (file: string, item: StaticImport) => item.kind !== "names" || isUsed(file);
  const seen = new Set<string>();
  return suiteFiles.map((suiteFile) =>
    graph
      .inOrder(suiteFile, follows, seen)
      .map((module) => module.file)
      .filter((file) => file !== suiteFile && /\.[cm]?[jt]sx?$/.test(file) && canBeDropped(file)),
  );
}

// The bridge that the tests use: another copy would have a state of its own.
function findJavaBridge(graph: ModuleGraph, suiteFiles: string[]): string | undefined {
  for (const module of suiteFiles.flatMap((file) => graph.inOrder(file))) {
    if (!module.imports.some(({ specifier }) => specifier === JAVA_BRIDGE_PACKAGE || specifier.startsWith(`${JAVA_BRIDGE_PACKAGE}/`))) continue;
    try {
      return createRequire(module.file).resolve(JAVA_BRIDGE_PACKAGE);
    } catch {
      // The compiler reports the missing package.
    }
  }
  return undefined;
}

async function writeFileModules(workDir: string, suiteFiles: string[]): Promise<void> {
  const cwd = realpathSync(process.cwd());
  for (const [i, file] of suiteFiles.entries()) {
    const names = [path.relative(workDir, file), path.relative(cwd, file)].map((name) => JSON.stringify(toPosix(name)));
    await writeFile(path.join(workDir, `file${i}.ts`), `import { beginFile } from "./registry.js";\nbeginFile(${names.join(", ")});\n`, "utf8");
  }
}

function importStatements(suiteFiles: string[], setupFiles: string[][]): string {
  const names: string[] = [];
  const importAs = (name: string, file: string) => {
    names.push(name);
    return `import * as ${name} from ${JSON.stringify(toPosix(file))};`;
  };
  const imports = suiteFiles.flatMap((file, i) => [
    `import "./file${i}.js";`,
    ...setupFiles[i].map((setupFile, j) => importAs(`setup${i}_${j}`, setupFile)),
    importAs(`suite${i}`, file),
  ]);
  // Used, so that these files also stay in the bundle of a project whose package.json has "sideEffects": false.
  return [...imports, `export const suites: unknown[] = [${names.join(", ")}];`].join("\n");
}

// frida-compile names files relative to its work folder, where nobody can follow the path.
function showPathsFromCwd(output: string, workDir: string): string {
  const cwd = realpathSync(process.cwd());
  return output.replace(
    /^((?:\u001b\[\d+m)*)([^\u001b\n]+?)(?=(?:\u001b\[\d+m)*:(?:\u001b\[\d+m)*\d+(?:\u001b\[\d+m)*:(?:\u001b\[\d+m)*\d+(?:\u001b\[\d+m)* - )/gm,
    (_, color: string, file: string) => {
      return color + toPosix(path.relative(cwd, path.resolve(workDir, file)));
    },
  );
}

interface CompilerResult {
  output: string;
  status: number | null;
  signal: NodeJS.Signals | null;
  error?: Error;
}

function runCompiler(args: string[], cwd: string): Promise<CompilerResult> {
  return new Promise((resolve) => {
    execFile(process.execPath, args, { cwd, shell: false, maxBuffer: 64 * 1024 * 1024 }, (failure, stdout, stderr) => {
      const code = failure === null ? 0 : failure.code;
      resolve({
        output: `${stdout}${stderr}`,
        status: typeof code === "number" ? code : null,
        signal: failure?.signal ?? null,
        // Node names what went wrong itself, such as ENOENT, instead of an exit code.
        ...(typeof code === "string" && { error: failure as Error }),
      });
    });
  });
}

// Compiler messages go to stderr, so that they don't pollute --reporter ndjson or a bundle on stdout.
const printToStderr = (output: string): void => void process.stderr.write(output);

export async function bundleAgent(testSuitePaths: string[], options: BundleAgentOptions = {}): Promise<string> {
  const { keep = false, allowImportsFrom = [], printCompilerOutput = printToStderr } = options;

  if (testSuitePaths.length === 0) {
    throw new Error("bundleAgent requires at least one test suite path.");
  }

  const projectRoot = getProjectRoot();
  const agentRuntimeSrcDir = getAgentRuntimeSrcDir();
  const fridaCompileCli = getFridaCompileCli();
  const allowedDirs = resolveAllowedDirs(allowImportsFrom);
  const suiteFiles = testSuitePaths.map((suitePath) => realpathSync(suitePath));
  refuseLinkedPatternDeclarations(suiteFiles);
  const workDir = realpathSync(await createWorkDir(projectRoot));
  const outfilePath = path.join(workDir, AGENT_BUNDLE_FILENAME);

  try {
    logger.info(`Agent runtime found in ${agentRuntimeSrcDir}`);
    await cp(agentRuntimeSrcDir, workDir, { recursive: true });

    const allowedRoots = allowedImportRoots(suiteFiles, workDir, allowedDirs);
    const graph = new ModuleGraph();
    const modules = suiteFiles.flatMap((file) => graph.inOrder(file));

    const javaBridge = findJavaBridge(graph, suiteFiles);
    if (javaBridge !== undefined) {
      await writeFile(path.join(workDir, "javaBridge.ts"), `export { default as Java } from ${JSON.stringify(toPosix(javaBridge))};\n`, "utf8");
    }
    await writeFileModules(workDir, suiteFiles);
    await disableTypeCheck(workDir);

    const entrypointPath = path.join(workDir, AGENT_ENTRYPOINT_FILENAME);

    const agentSource = await readFile(entrypointPath, "utf8");
    if (!agentSource.includes(IMPORT_MARKER)) {
      throw new Error(`Marker "${IMPORT_MARKER}" not found in ${entrypointPath}`);
    }

    // Keeps "type" and "sideEffects" of the project's package.json away from the runtime's files.
    await writeFile(path.join(workDir, "package.json"), JSON.stringify({ type: "module" }), "utf8");
    await prepareTypeCheckConfig(projectRoot, workDir);

    const compile = async (setupFiles: string[][]) => {
      await writeFile(
        entrypointPath,
        agentSource.replace(IMPORT_MARKER, () => importStatements(suiteFiles, setupFiles)),
        "utf8",
      );
      const { output: rawOutput, status, signal, error } = await runCompiler([fridaCompileCli, entrypointPath, "-o", outfilePath], workDir);
      const output = escapeControlCharsExceptColors(showPathsFromCwd(rawOutput, workDir));
      const print = () => {
        if (output !== "") printCompilerOutput(output.endsWith("\n") ? output : `${output}\n`);
      };
      if (status !== 0) {
        print();
        throw new Error(describeCompileFailure({ entrypointPath, testSuitePaths, output, status, signal, error }), { cause: error });
      }
      const bundle = await readFile(outfilePath, "utf8");
      return { bundle, files: filesNamedInBundle(bundle, workDir), print };
    };

    let setupFiles = suiteFiles.map((): string[] => []);
    let compiled = await compile(setupFiles);
    // A setup file can use further files that only then are in the bundle.
    while (modules.some((module) => canBeDropped(module.file))) {
      const found = findSetupFiles(graph, suiteFiles, compiled.files);
      if (found.flat().length <= setupFiles.flat().length) break;
      setupFiles = found;
      compiled = await compile(setupFiles);
    }
    compiled.print();

    if (!compiled.files.has(realpathSync(entrypointPath))) {
      throw new Error(
        "Can't check which files are in the bundle: frida-compile doesn't name them. Install the frida-compile that frida-test depends on.",
      );
    }
    // The compiler puts the constants of an enum into the code that uses them, without a trace of their file.
    const filesOfEnums = modules.filter((module) => module.declaresEnum).map((module) => module.file);
    try {
      refuseFilesOutside([...compiled.files, ...filesOfEnums], allowedRoots);
    } catch (error) {
      await rm(outfilePath, { force: true });
      throw error;
    }

    logger.info(`Agent bundle successfully created and saved at ${outfilePath}.`);

    return compiled.bundle;
  } finally {
    if (!keep) {
      logger.info(`Cleaning up workdir.`);
      await deleteWorkDir(workDir);
    }
  }
}
