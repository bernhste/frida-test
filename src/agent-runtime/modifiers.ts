import { createMatcher, describeCaught, Expectation, matchesThrown, type Assertions, type ErrorMatch } from "./matchers.js";
import { trackAssertion } from "./openAssertions.js";

export interface Matchers<T> extends Assertions<T> {
  readonly not: Matchers<T>;
  readonly resolves: AsyncMatcher<Awaited<T>>;
  readonly rejects: AsyncMatcher<unknown>;
}

type Promisify<M> = {
  [K in keyof M]: M[K] extends (...args: infer A) => void ? (...args: A) => Promise<void> : never;
};

export interface AsyncMatcher<T> extends Promisify<Assertions<T>> {
  readonly not: AsyncMatcher<T>;
}

type SyncMethodName = keyof Assertions<unknown>;

type Settled = { ok: true; value: unknown } | { ok: false; value: unknown };

async function settle(awaited: unknown): Promise<Settled> {
  try {
    return { ok: true, value: await awaited };
  } catch (error) {
    return { ok: false, value: error };
  }
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (typeof value === "object" || typeof value === "function") && value !== null && typeof (value as PromiseLike<unknown>).then === "function";
}

function createAsyncMatcher<T>(awaited: unknown, mode: "resolves" | "rejects", negated: boolean): AsyncMatcher<T> {
  async function invoke(method: SyncMethodName, args: unknown[]): Promise<void> {
    if (!isPromiseLike(awaited)) {
      throw new Error(`Expected a Promise for .${mode} but received ${describeCaught(awaited)}`);
    }
    const result = await settle(awaited);

    if (mode === "resolves") {
      if (!result.ok) {
        throw new Error(`Expected promise to resolve but it rejected with ${describeCaught(result.value)}`);
      }
      const sync = createMatcher(result.value, negated) as unknown as Record<SyncMethodName, (...a: unknown[]) => void>;
      sync[method](...args);
      return;
    }

    if (result.ok) {
      throw new Error(`Expected promise to reject but it resolved with ${describeCaught(result.value)}`);
    }

    if (method === "toThrow") {
      const [errorMatch] = args as [ErrorMatch | undefined];
      const matches = errorMatch === undefined || matchesThrown(result.value, errorMatch);
      const passed = negated ? !matches : matches;
      if (!passed) {
        const phrase = negated ? "not to" : "to";
        throw new Error(
          errorMatch === undefined
            ? `Expected promise ${phrase} reject`
            : `Expected promise ${phrase} reject with a matching error but got ${describeCaught(result.value)}`,
        );
      }
      return;
    }

    const sync = createMatcher(result.value, negated) as unknown as Record<SyncMethodName, (...a: unknown[]) => void>;
    sync[method](...args);
  }

  return new Proxy({} as AsyncMatcher<T>, {
    get(_target, prop: string | symbol): unknown {
      if (prop === "not") return createAsyncMatcher(awaited, mode, !negated);
      // Read by an await: the assertion ends without a matcher.
      if (prop === "then") {
        const missing = Promise.reject(new Error(`Expected a matcher after .${mode}, e.g. await expect(promise).${mode}.toEqual(value)`));
        return missing.then.bind(missing);
      }
      return (...args: unknown[]): Promise<void> => trackAssertion(() => invoke(prop as SyncMethodName, args));
    },
  });
}

export function createResolvesMatcher<T>(awaited: unknown, negated = false): AsyncMatcher<T> {
  return createAsyncMatcher<T>(awaited, "resolves", negated);
}

export function createRejectsMatcher<T>(awaited: unknown, negated = false): AsyncMatcher<T> {
  return createAsyncMatcher<T>(awaited, "rejects", negated);
}

class ModifiableExpectation extends Expectation {
  get not(): ModifiableExpectation {
    return new ModifiableExpectation(this.actual, !this.negated);
  }
  get resolves(): AsyncMatcher<unknown> {
    return createResolvesMatcher(this.actual, this.negated);
  }
  get rejects(): AsyncMatcher<unknown> {
    return createRejectsMatcher(this.actual, this.negated);
  }
}

export function createExpectMatcher<T>(actual: T, negated = false): Matchers<T> {
  return new ModifiableExpectation(actual, negated) as unknown as Matchers<T>;
}
