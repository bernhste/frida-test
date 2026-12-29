import { callSite, type CallSite } from "./callSite.js";

type OpenAssertions = Map<Promise<void>, CallSite>;

let openInStep: OpenAssertions = new Map();

// An await, .catch() and Promise.all() all call then(), so an assertion whose then() nobody called isn't awaited.
class AssertionPromise extends Promise<void> {
  // The promises that then() returns are ordinary ones.
  static override get [Symbol.species](): PromiseConstructor {
    return Promise;
  }

  openIn?: OpenAssertions;

  override then<A = void, B = never>(
    onFulfilled?: ((value: void) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    this.openIn?.delete(this);
    return super.then(onFulfilled, onRejected);
  }
}

export function trackAssertion(run: () => Promise<void>): Promise<void> {
  const site = callSite();
  const assertion = new AssertionPromise((resolve, reject) => void run().then(resolve, reject));
  // Its failure is reported at the end of the step, not as an unhandled rejection.
  Promise.prototype.then.call(assertion, undefined, () => {});
  assertion.openIn = openInStep;
  openInStep.set(assertion, site);
  return assertion;
}

export class NotAwaitedError extends Error {
  constructor(
    readonly reason: unknown,
    readonly site: CallSite,
  ) {
    super("An assertion that wasn't awaited failed");
  }
}

export interface AssertionTracker {
  isWaiting(): boolean;
  settle(): Promise<void>;
}

// Each step has assertions of its own: one that never settles must not reach into the next step.
export function trackAssertionsOfStep(): AssertionTracker {
  const open: OpenAssertions = new Map();
  openInStep = open;
  let waiting = false;
  return {
    isWaiting: () => waiting,
    async settle(): Promise<void> {
      let failure: NotAwaitedError | undefined;
      waiting = true;
      for (const [assertion, site] of open) {
        try {
          await assertion;
        } catch (reason) {
          failure ??= new NotAwaitedError(reason, site);
        }
      }
      waiting = false;
      if (failure !== undefined) throw failure;
    },
  };
}
