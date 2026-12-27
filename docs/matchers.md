# Matchers

[← Back to README](../README.md)

`expect(actualValue)` returns a `Matchers` object which we can use to test for the expected value. Use the following functions to do that:

| Matcher                                    | Description                                                                                                                                                                                                                                               |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.toBe(value)`                             | The same value or object, as `Object.is()` tells: like `===`, but `NaN` is `NaN` and `0` isn't `-0`                                                                                                                                                       |
| `.toEqual(value)`                          | Deep equality; properties whose value is `undefined` are ignored                                                                                                                                                                                          |
| `.toBeTruthy()`                            | Value is truthy                                                                                                                                                                                                                                           |
| `.toBeFalsy()`                             | Value is falsy                                                                                                                                                                                                                                            |
| `.toBeNull()`                              | Value is strictly `null`                                                                                                                                                                                                                                  |
| `.toBeDefined()`                           | Value is not `undefined`                                                                                                                                                                                                                                  |
| `.toBeUndefined()`                         | Value is `undefined`                                                                                                                                                                                                                                      |
| `.toBeNaN()`                               | Value is `NaN`                                                                                                                                                                                                                                            |
| `.toBeGreaterThan(value)`                  | Numeric value is greater than `value`                                                                                                                                                                                                                     |
| `.toBeGreaterThanOrEqual(value)`           | Numeric value is greater than or equal to `value`                                                                                                                                                                                                         |
| `.toBeLessThan(value)`                     | Numeric value is less than `value`                                                                                                                                                                                                                        |
| `.toBeLessThanOrEqual(value)`              | Numeric value is less than or equal to `value`                                                                                                                                                                                                            |
| `.toBeCloseTo(value, numDigits?)`          | Numeric value is within `10^-numDigits / 2` of `value` (`numDigits` defaults to `2`)                                                                                                                                                                      |
| `.toBeInstanceOf(Class)`                   | Value is an `instanceof Class`                                                                                                                                                                                                                            |
| `.toHaveLength(value)`                     | Value has a numeric `.length` equal to `value`                                                                                                                                                                                                            |
| `.toMatch(expected)`                       | String contains the substring `expected`, or matches the `RegExp` `expected`                                                                                                                                                                              |
| `.toHaveProperty(keyPath, value?)`         | Value has a property at `keyPath` (a dot path like `"a.b.0"` or an array like `["a", "b", 0]`); checked with deep equality against `value` when given                                                                                                     |
| `.toMatchObject(value)`                    | Value recursively contains at least the properties in `value` (deep subset match); arrays must match length-for-length. Typed arrays, `Map`, `Set` and `Date` in it are compared as a whole; a typed array also matches a plain array with the same items |
| `.toContain(value)`                        | Array, `Set`, or string contains `value` (array/`Set` items compared with `===`, except that `NaN` is found)                                                                                                                                              |
| `.toContainEqual(value)`                   | Array or `Set` contains an item deeply equal to `value`                                                                                                                                                                                                   |
| `.toThrow(errorMatch?)`                    | Function throws; `errorMatch` can be a substring, a `RegExp` matched against the message, an `Error` instance (message equality only), or an `Error` class (`instanceof` check)                                                                           |
| `.toHaveBeenCalled()`                      | Mock/spy was called at least once                                                                                                                                                                                                                         |
| `.toHaveBeenCalledTimes(count)`            | Mock/spy was called exactly `count` times                                                                                                                                                                                                                 |
| `.toHaveBeenCalledWith(...expected)`       | Mock/spy was called (at any point) with the expected arguments                                                                                                                                                                                            |
| `.toHaveBeenLastCalledWith(...expected)`   | Mock/spy's most recent call had the expected arguments                                                                                                                                                                                                    |
| `.toHaveBeenNthCalledWith(n, ...expected)` | Mock/spy's `n`th call (1-indexed) had the expected arguments                                                                                                                                                                                              |

> [!NOTE]
> `frida-test` tests itself. So for examples of all matchers and more, have a look at the `*.test.ts` files located in the [test folder](../tests/).

## How Values Are Compared

`toEqual`, `toMatchObject`, `toContainEqual`, `toHaveProperty` with a value and the `toHaveBeenCalledWith` family compare deeply:

- **Properties whose value is `undefined`** are ignored, also at the end of an array, as in Jest: `[1, undefined]` equals `[1]`. The arguments of a call are counted: `toHaveBeenCalledWith(1)` doesn't match `mock(1, undefined)`.
- **`NativePointer`** is compared by its address, not by the memory it points to.
- **`Int64` and `UInt64`** are compared by value. A Java `long` and an Objective-C `NSUInteger` arrive as these types: compare them with `int64(0)`, or convert them with `.toNumber()`. `toBe(0)` never matches one, and a zero is truthy.
- **`ArrayBuffer` and `DataView`** are compared by their bytes.
- **`Module`, `DebugSymbol` and `Instruction`** are compared by their fields, a CPU context by its registers.
- **Other objects of Frida** that don't show their state, such as a `File` or a `ModuleMap`, only equal themselves.
- **Errors** are compared by `name`, `message` and their own enumerable properties, not by their `cause` or by where they were created.

Values of different types are never equal, so `ptr(1)` doesn't equal `int64(1)`.

### Java and Objective-C Objects

Wrappers from `frida-java-bridge` and `frida-objc-bridge` stand for live objects in the VM. They are equal when they refer to the same object:

- **Java objects**, as JNI `IsSameObject` tells. Two wrappers of one object, e.g. after `Java.cast()`, are equal although their JNI references differ.
- **Java classes** (`Java.use()`), when they are the same class.
- **Objective-C objects**, by their `handle`.

Two wrappers of one object are different JavaScript objects, so use `toEqual` and not `toBe` to check that they refer to the same object.

Their contents are not compared, as that would run the app's `equals()` or `isEqual:` inside the assertion: two `java.lang.String`s with the same text are not equal. Compare contents explicitly, e.g. `expect(a.equals(b)).toBe(true)` or `expect(a.toString()).toBe(b.toString())`.

## Failure Output

A failed assertion throws an `AssertionError`, a subclass of `Error`. The console prints its message, then a line diff, then the frames of its stack. The diff compares the expected and the received value of `toBe`, `toEqual`, `toMatch`, `toMatchObject`, `toHaveProperty` with a value and the `toHaveBeenCalledWith` family. A negated assertion (`.not`) has none.

- **Values** are printed with one property per line and sorted keys. What `JSON.stringify` loses is kept: `undefined`, `NaN`, `-0`, `Map`, `Set`, bytes of an `ArrayBuffer`, circular references, and Frida's values as `ptr("0x…")`, `int64("…")` and `uint64("…")`.
- **Long values** are cut after 100 items. If the difference is in a part that isn't printed, a line says so.
- **Ignored properties**, whose value is `undefined`, are left out of both sides, so the diff only shows what made the assertion fail.
- **Values that can't be printed**, such as a revoked `Proxy`, are shown as `Name <cannot be formatted: reason>`, and a getter that throws as `[Threw: reason]`.
- **An error while comparing** fails the assertion with a message that names the matcher and the error.

Each suite's results are printed as one block on stdout, failures included. stderr carries the warnings and errors of `frida-test` itself.

## Modifiers

| Modifier    | Description                                                                                                                                                                                                                                    |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.not`      | Inverts the assertion result, e.g. `expect(2 + 2).not.toBe(5)`                                                                                                                                                                                 |
| `.resolves` | Unwraps a resolved promise so a matcher applies to its value; the assertion must be `await`ed; one that isn't is awaited at the end of the test and says so if it fails. The received value must actually be a `Promise` - it fails otherwise  |
| `.rejects`  | Unwraps a rejected promise so a matcher applies to its reason; the assertion must be `await`ed; one that isn't is awaited at the end of the test and says so if it fails. The received value must actually be a `Promise` - it fails otherwise |

```typescript
await expect(fetchUser(1)).resolves.toEqual({ id: 1, name: "Ada" });
await expect(fetchUser(-1)).rejects.toThrow("not found");

// modifiers compose:
await expect(fetchUser(1)).resolves.not.toBeNull();
```
