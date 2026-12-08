import chalk from "chalk";
import { escapeControlChars } from "./sanitize.js";

let verbose = false;

export const logger = {
  setVerbose: (value: boolean) => {
    verbose = value;
  },
  info: (msg: string) => {
    if (verbose) console.log(`${chalk.blue("[i]")} ${escapeControlChars(msg)}`);
  },
  warn: (msg: string) => console.error(`${chalk.yellow("[!]")} ${escapeControlChars(msg)}`),
  error: (msg: string) => console.error(`${chalk.red("[!]")} ${escapeControlChars(msg)}`),
};
