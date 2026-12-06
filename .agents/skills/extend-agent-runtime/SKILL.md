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
   - Implement it inside `createMatcher<T>(actual, negated)`.
   - Use `check(condition, message)` and `${phrase}` (`"not to"` vs `"to"`) so `.not` negation works automatically.
   - Validate operand types up front (e.g., `assertIsNumber` or `isMock`) with `assert(...)` — precondition failures should throw unconditionally regardless of `negated`.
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

Because `npm run build` (`tsc -b`) excludes `src/agent-runtime/`, you **must** run `frida-test-compile` to typecheck and bundle the agent runtime against `tests/integration/suites/`:

1. Build host artifacts: `npm run build`
2. Run host unit tests & typecheck: `npm run test:unit && npx tsc -p tests/unit/tsconfig.json`
3. Compile & typecheck the agent runtime + integration suites:
   `node ./bin/frida-test-compile.js ./tests/integration/suites -o /tmp/frida-test-agent.js`
4. If a target device or `frida-server` is reachable, execute the integration suites end-to-end (see the `run-integration-tests` skill).
