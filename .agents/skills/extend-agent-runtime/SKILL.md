---
name: extend-agent-runtime
description: >-
  Add or modify Jest-style matchers, modifiers (.not, .resolves, .rejects),
  lifecycle hooks, suite registry behavior, or mock/spy APIs in src/agent-runtime/.
  Use this skill when extending frida-test's in-process testing API.
---

# Extending the `frida-test` Agent Runtime

`src/agent-runtime/` runs inside the target process on Frida's GumJS engine and is excluded from the root `tsconfig.json`. Extending its public API requires keeping runtime code, published TypeScript declarations, modifiers, self-tests, and documentation in sync.

## 1. Respect GumJS Runtime Constraints

- Do **not** import `node:*` modules or Node-only npm packages anywhere in `src/agent-runtime/`.
- If host-agent wire changes are needed, update [protocol.ts](../../../src/host/protocol.ts) (keeping it free of Node imports) and run `npm run build` first so `dist/host/protocol.d.ts` is updated before bundling.

## 2. Coordinate Files by Feature Type

### Adding or Updating a Matcher

1. **[matchers.ts](../../../src/agent-runtime/matchers.ts)**:
   - Add the method signature to `Assertions<T>`.
   - Implement it in the table `MATCHERS`, as `(actual, helpers) => (expected) => ...`: a matcher is only created when a test reads it, so that `expect()` stays cheap.
   - Use the helpers `check(condition, message)` and `${phrase}` (`"not to"` vs `"to"`) so `.not` negation works automatically, and `compare(condition, message, comparison)` if a failure should show a diff.
   - Validate operand types up front (e.g., `assertIsNumber` or `isMock`) with `assert(...)`: precondition failures should throw unconditionally regardless of `negated`.
2. **[modifiers.ts](../../../src/agent-runtime/modifiers.ts)**:
   - `Promisify<Assertions<T>>` automatically exposes new `Assertions<T>` methods on `.resolves` and `.rejects`.
   - Check `createAsyncMatcher` if the matcher inspects thrown errors or functions (like `toThrow`, which has explicit `.rejects` handling on rejected values rather than invoking `actual()`).

### Adding or Updating Mocks, Spies, Hooks, or Globals

1. Implement behavior in [mock.ts](../../../src/agent-runtime/mock.ts), [spy.ts](../../../src/agent-runtime/spy.ts), [fridaTest.ts](../../../src/agent-runtime/fridaTest.ts), or [registry.ts](../../../src/agent-runtime/registry.ts).
2. If exposing or changing a global or `fridaTest.*` member, update **both**:
   - [globals.ts](../../../src/agent-runtime/globals.ts) (`declare global` + `Object.assign(globalThis, ...)`)
   - [globals.d.ts](../../../src/agent-runtime/globals.d.ts) (published `"types"` entrypoint in `package.json`)

## 3. Write Dogfood Integration Tests

Add or update tests under `tests/integration/suites/*.test.ts` covering:

1. **Passing assertions**: Direct positive expectations.
2. **Failing assertions**: Verify that invalid inputs throw clear errors:
   - Sync: `expect(() => { expect(actual).myMatcher(expected); }).toThrow(/expected message/);`
   - Async modifiers: `await expect(expect(promise).resolves.myMatcher(expected)).rejects.toThrow();`
3. **Modifier composition**: Test `.not`, `.resolves`, `.rejects`, and `.resolves.not` / `.rejects.not` where applicable.

## 4. Update Documentation

Update the Matchers and Modifiers tables in [docs/matchers.md](../../../docs/matchers.md), the mocking docs in [docs/mocking.md](../../../docs/mocking.md), or the hooks docs in [docs/writing-tests.md](../../../docs/writing-tests.md) to reflect the new public API; touch [README.md](../../../README.md) only if the getting-started overview changes.

## 5. Verification Checklist

`npm run build` leaves `src/agent-runtime/` out, and `frida-test-compile` compiles it without a type check, so that the compiler options of a user's project don't apply to it. `npm run check` does both:

1. Run the static checks: `npm run check` (`typecheck-agent` type checks the agent runtime, `compile-suites` compiles it with the integration suites)
2. Run the unit tests: `npm run test:unit`
3. If a target device or `frida-server` is reachable, execute the integration suites end-to-end (see the `run-integration-tests` skill).
