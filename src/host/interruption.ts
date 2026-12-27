import { logger } from "./logger.js";

const EXIT_CODES = { SIGINT: 130, SIGTERM: 143 } as const;
// npx, npm and timeout(1) pass a signal on that the terminal or the shell already sent to the whole process group.
const REPEATED_SIGNAL_MS = 500;

export class Interrupted extends Error {
  constructor(
    message: string,
    readonly exitCode: number,
  ) {
    super(message);
  }
}

export class Interruption {
  private readonly controller = new AbortController();
  private firstSignalAt?: number;
  // Set while watch mode waits for changes: Ctrl+C is the normal way to end it.
  stopWatching?: () => void;

  constructor(
    private readonly exitNow: (code: number) => void = (code) => process.exit(code),
    private readonly now: () => number = () => performance.now(),
  ) {}

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get reason(): Interrupted | undefined {
    return this.signal.aborted ? (this.signal.reason as Interrupted) : undefined;
  }

  listen(): void {
    for (const name of ["SIGINT", "SIGTERM"] as const) process.on(name, () => this.onSignal(name));
    process.stdout.on("error", (error) => this.onOutputError(error));
    // Nothing can be reported without stderr, but the results still go to stdout and the report.
    process.stderr.on("error", () => {});
  }

  onSignal(name: keyof typeof EXIT_CODES): void {
    if (this.firstSignalAt !== undefined) {
      if (this.now() - this.firstSignalAt >= REPEATED_SIGNAL_MS) this.exitNow(EXIT_CODES[name]);
      return;
    }
    this.firstSignalAt = this.now();
    if (name === "SIGINT" && this.stopWatching !== undefined) {
      this.stopWatching();
      return;
    }
    this.abort(new Interrupted(`Interrupted by ${name}`, EXIT_CODES[name]));
  }

  onOutputError(error: Error): void {
    this.abort(new Interrupted(`Can't write to stdout: ${error.message}`, 1));
  }

  private abort(reason: Interrupted): void {
    if (this.signal.aborted) return;
    logger.error(`${reason.message}: cleaning up...`);
    this.controller.abort(reason);
  }
}
