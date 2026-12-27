import chalk from "chalk";
import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { bundleAgent } from "./bundler.js";
import { CliError } from "./cli-options.js";
import { collectTestSuitePaths } from "./collector.js";
import { logger } from "./logger.js";
import { refuseLinkOutOfProject } from "./project-files.js";
import { fridaTestVersion } from "./version.js";

const usage = `
  Usage: frida-test-compile [options] <path>...

  Options:
    -o, --output <path>             Path of the output file for the compiled agent bundle (default: stdout)
    -k, --keep-bundle               Keep the generated agent bundle in .frida-test-cache/
    --allow-imports-from <dir>      Allow test files to import files from this folder outside the project (may be used multiple times)
    -h, --help                      Show this help message
    --version                       Show the version of frida-test
`;

function fail(message: string): never {
  throw new CliError(message);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      output: { type: "string", short: "o" },
      "keep-bundle": { type: "boolean", short: "k", default: false },
      "allow-imports-from": { type: "string", multiple: true, default: [] },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", default: false },
    },
  });

  if (values.help) {
    console.log(usage);
    return;
  }
  if (values.version) {
    console.log(fridaTestVersion());
    return;
  }

  if (positionals.length === 0) {
    fail("Missing required argument <path>...");
  }

  if (values.output) refuseLinkOutOfProject(values.output);

  const testSuitePaths = await collectTestSuitePaths(positionals);

  const bundle = await bundleAgent(testSuitePaths, { keep: values["keep-bundle"], allowImportsFrom: values["allow-imports-from"] });

  if (values.output) {
    refuseLinkOutOfProject(values.output);
    await writeFile(values.output, bundle, "utf8");
  } else {
    console.log(bundle);
  }
}

main().catch((error: unknown) => {
  if (error instanceof CliError) {
    logger.error(error.message);
    console.log(chalk.dim(usage));
  } else {
    const msg = error instanceof Error ? error.message : String(error);
    logger.error(`Fatal error: ${msg}`);
  }
  process.exitCode = 1;
});
