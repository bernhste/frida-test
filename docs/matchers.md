# Matchers

[← Back to README](../README.md)

`expect(actualValue)` returns a `Matchers` object which we can use to test for the expected value. Use the following functions to do that:

| Matcher                                    | Description                                                                                                                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.toBe(value)`                             | Strict equality (`===`)                                                                                                                                                         |
| `.toEqual(value)`                          | Deep equality; properties whose value is `undefined` are ignored                                                                                                                |
| `.toBeTruthy()`                            | Value is truthy                                                                                                                                                                 |
| `.toBeFalsy()`                             | Value is falsy                                                                                                                                                                  |
| `.toBeNull()`                              | Value is strictly `null`                                                                                                                                                        |
| `.toBeDefined()`                           | Value is not `undefined`                                                                                                                                                        |
| `.toBeUndefined()`                         | Value is `undefined`                                                                                                                                                            |
| `.toBeNaN()`                               | Value is `NaN`                                                                                                                                                                  |
| `.toBeGreaterThan(value)`                  | Numeric value is greater than `value`                                                                                                                                           |
| `.toBeGreaterThanOrEqual(value)`           | Numeric value is greater than or equal to `value`                                                                                                                               |
| `.toBeLessThan(value)`                     | Numeric value is less than `value`                                                                                                                                              |
| `.toBeLessThanOrEqual(value)`              | Numeric value is less than or equal to `value`                                                                                                                                  |
| `.toBeCloseTo(value, numDigits?)`          | Numeric value is within `10^-numDigits / 2` of `value` (`numDigits` defaults to `2`)                                                                                            |
| `.toBeInstanceOf(Class)`                   | Value is an `instanceof Class`                                                                                                                                                  |
| `.toHaveLength(value)`                     | Value has a numeric `.length` equal to `value`                                                                                                                                  |
| `.toMatch(expected)`                       | String contains the substring `expected`, or matches the `RegExp` `expected`                                                                                                    |
| `.toHaveProperty(keyPath, value?)`         | Value has a property at `keyPath` (a dot path like `"a.b.0"` or an array like `["a", "b", 0]`); checked with deep equality against `value` when given                           |
| `.toMatchObject(value)`                    | Value recursively contains at least the properties in `value` (deep subset match); arrays must match length-for-length                                                          |
| `.toContain(value)`                        | Array, `Set`, or string contains `value` (array/`Set` items compared with `===`)                                                                                                |
| `.toContainEqual(value)`                   | Array or `Set` contains an item deeply equal to `value`                                                                                                                         |
| `.toThrow(errorMatch?)`                    | Function throws; `errorMatch` can be a substring, a `RegExp` matched against the message, an `Error` instance (message equality only), or an `Error` class (`instanceof` check) |
| `.toHaveBeenCalled()`                      | Mock/spy was called at least once                                                                                                                                               |
| `.toHaveBeenCalledTimes(count)`            | Mock/spy was called exactly `count` times                                                                                                                                       |
| `.toHaveBeenCalledWith(...expected)`       | Mock/spy was called (at any point) with the expected arguments                                                                                                                  |
| `.toHaveBeenLastCalledWith(...expected)`   | Mock/spy's most recent call had the expected arguments                                                                                                                          |
| `.toHaveBeenNthCalledWith(n, ...expected)` | Mock/spy's `n`th call (1-indexed) had the expected arguments                                                                                                                    |

> [!NOTE]
> `frida-test` tests itself. So for examples of all matchers and more, have a look at the `*.test.ts` files located in the [test folder](../tests/).

The matchers that compare deeply (`toEqual`, `toMatchObject`, `toContainEqual`, `toHaveProperty` with a value, and the `toHaveBeenCalledWith` family) compare values that hold their value internally, without own enumerable properties, by value: Frida's `NativePointer` (by address, with `.equals()`), `Int64` and `UInt64` (by value), and `ArrayBuffer` and `DataView` (by their bytes). Values of different types are never equal, so `ptr(1)` does not equal `int64(1)`. A pointer is compared by its address, not by the memory it points to. `Module` and `DebugSymbol` are compared by their fields, in QuickJS as in V8. Errors are compared by `name` and `message` besides their own properties, not by where they were created.

Wrappers from `frida-java-bridge` and `frida-objc-bridge` stand for live objects in the VM, and are equal when they refer to the same object: Java objects as JNI `IsSameObject` tells (two wrappers of one object, e.g. after `Java.cast()`, are equal although their JNI references differ), Java classes (`Java.use()`) when they are the same class, and ObjC objects by their `handle`. Their contents are not compared, as that would run the app's `equals()` or `isEqual:` inside the assertion: two distinct `java.lang.String`s with the same text are not equal. To compare contents, do so explicitly, e.g. `expect(a.equals(b)).toBe(true)` or `expect(a.toString()).toBe(b.toString())`. As two wrappers of one object are different JavaScript objects, use `toEqual`, not `toBe`, to check that they refer to the same object.

When a matcher that compares two values fails (`toBe`, `toEqual`, `toMatch`, `toMatchObject`, `toHaveProperty` with a value, and the `toHaveBeenCalledWith` family), `frida-test` prints a line diff of the expected and received values under the error, as Jest does. The values are printed one property per line with sorted keys, and keep what `JSON.stringify` loses: `undefined`, `NaN`, `-0`, `Map`, `Set`, `ArrayBuffer` and `DataView` (as hex bytes), circular references, and Frida's `NativePointer`, `Int64` and `UInt64` (as `ptr("0x…")`, `int64("…")`, `uint64("…")`). For the matchers that ignore properties whose value is `undefined` (`toEqual`, `toHaveProperty` with a value, and the `toHaveBeenCalledWith` family), those properties are left out of both values, so the diff shows only the differences that made the assertion fail; `undefined` is still printed where it is the value compared, such as an array item or the value itself. A negated assertion (`.not`) has no diff. Assertion failures are thrown as `AssertionError`, a subclass of `Error`. The console prints a failure's message once, then the diff, then the frames of its stack. Values in a failure's message are formatted the same way, and arrays, objects, `Map`s and `Set`s in it are cut after their first 100 items. A message and a diff are built only when an assertion fails. A value that cannot be printed, such as a revoked `Proxy` or one whose `ownKeys` trap is broken, is shown as `Name <cannot be formatted: reason>`, and a property whose getter throws as `[Threw: reason]`; the rest of the value is still printed. If comparing the values throws (`toEqual`, `toMatchObject`, `toHaveProperty`, `toContainEqual` and the `toHaveBeenCalledWith` family), the assertion fails with an `AssertionError` that names the matcher and the error. The console prints each suite's results as one block on stdout, failures included, so a CI log that merges stdout and stderr keeps every failure under its test; stderr carries `frida-test`'s own warnings and errors.

## Modifiers

| Modifier    | Description                                                                                                                                                          |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.not`      | Inverts the assertion result, e.g. `expect(2 + 2).not.toBe(5)`                                                                                                       |
| `.resolves` | Unwraps a resolved promise so a matcher applies to its value; the assertion must be `await`ed. The received value must actually be a `Promise` - it fails otherwise  |
| `.rejects`  | Unwraps a rejected promise so a matcher applies to its reason; the assertion must be `await`ed. The received value must actually be a `Promise` - it fails otherwise |

```typescript
await expect(fetchUser(1)).resolves.toEqual({ id: 1, name: "Ada" });
await expect(fetchUser(-1)).rejects.toThrow("not found");

// modifiers compose:
await expect(fetchUser(1)).resolves.not.toBeNull();
```
