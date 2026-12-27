import type { Cancellable } from "frida";

const MIN_START_LIMIT_S = 60;
const UNDO_TIMEOUT_MS = 5000;

export interface StartGuard {
  run<T>(step: string, start: (cancellable?: Cancellable) => Promise<T>, undo?: (result: T) => Promise<unknown>): Promise<T>;
}

export const UNLIMITED_START: StartGuard = { run: (_step, start) => start() };

export async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  const settled = promise.then(
    () => true as const,
    () => true as const,
  );
  try {
    return await Promise.race([settled, gaveUp]);
  } finally {
    clearTimeout(timer);
  }
}

export async function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  promise.catch(() => {});
  signal.throwIfAborted();
  const aborted = Promise.withResolvers<never>();
  const onAbort = (): void => aborted.reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([promise, aborted.promise]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

// A small -t is meant for the tests: the start of a slow phone must not fail because of it.
export function startLimitFor(timeoutSeconds: number): number {
  return timeoutSeconds === 0 ? 0 : Math.max(timeoutSeconds, MIN_START_LIMIT_S);
}

export class StartLimit implements StartGuard {
  private readonly deadline: number;

  constructor(
    private readonly seconds: number,
    private readonly signal: AbortSignal,
    private readonly createCancellable: () => Cancellable,
  ) {
    this.deadline = performance.now() + seconds * 1000;
  }

  async run<T>(step: string, start: (cancellable?: Cancellable) => Promise<T>, undo?: (result: T) => Promise<unknown>): Promise<T> {
    this.signal.throwIfAborted();
    const cancellable = this.createCancellable();
    const started = start(cancellable);
    const { promise: gaveUp, reject: giveUp } = Promise.withResolvers<never>();
    let pending = true;
    const settled = started.finally(() => (pending = false));

    const onAbort = (): void => giveUp(this.signal.reason);
    this.signal.addEventListener("abort", onAbort, { once: true });
    const timer =
      this.seconds > 0
        ? setTimeout(
            () =>
              giveUp(
                new Error(
                  `${step} took too long: the start of a run has ${this.seconds} second(s), which is the value of -t, but at least ${MIN_START_LIMIT_S} (-t 0 disables the limit)`,
                ),
              ),
            Math.max(0, this.deadline - performance.now()),
          )
        : undefined;

    try {
      return await Promise.race([settled, gaveUp]);
    } catch (error) {
      if (pending) {
        // Cancelling only ends the call on this side: what it already started on the device is known once it returns.
        if (undo !== undefined) await settlesWithin(started.then(undo), UNDO_TIMEOUT_MS);
        cancellable.cancel();
      }
      throw error;
    } finally {
      clearTimeout(timer);
      this.signal.removeEventListener("abort", onAbort);
    }
  }
}
