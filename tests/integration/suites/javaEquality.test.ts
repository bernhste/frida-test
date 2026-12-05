/// <reference types="../../../src/agent-runtime/globals.d.ts" />
// Deep equality of frida-java-bridge wrappers: a wrapper stands for a live Java object, so two wrappers are equal when
// they refer to the same object (JNI IsSameObject), not when their JNI references, fields or contents match. Class
// wrappers (Java.use) are equal when they refer to the same class. Skipped where the target has no Java VM.
import JavaBridge from "frida-java-bridge";

// The bridge's typings model each class's members; these tests only need a few of them.
const Java = JavaBridge as any;

const describeJava = Java.available ? describe : describe.skip;

describeJava("Java wrapper equality", () => {
  beforeAll(() => new Promise<void>((resolve) => Java.perform(() => resolve())));

  const JString = () => Java.use("java.lang.String");
  const JInteger = () => Java.use("java.lang.Integer");

  it("should consider wrappers of the same object equal, even with different JNI references", () => {
    const text = JString().$new("hello");
    const asObject = Java.cast(text, Java.use("java.lang.Object"));
    expect(asObject.$h.equals(text.$h)).toBe(false);
    expect(asObject).toEqual(text);
    expect(text).toEqual(text);
    // Cached by Integer.valueOf, so both calls return the same object.
    expect(JInteger().valueOf(5)).toEqual(JInteger().valueOf(5));
  });

  it("should not consider different objects equal, even with equal contents", () => {
    const a = JString().$new("hello");
    const b = JString().$new("hello");
    expect(a.equals(b)).toBe(true);
    expect(a).not.toEqual(b);
    expect(() => expect(a).toEqual(b)).toThrow();
    expect(JInteger().$new(1000)).not.toEqual(JInteger().$new(1000));
  });

  it("should compare class wrappers by the class they refer to", () => {
    expect(JString()).toEqual(Java.use("java.lang.String"));
    expect(JString()).not.toEqual(JInteger());
    expect(JString()).not.toEqual(JString().$new("hello"));
  });

  it("should not consider a wrapper equal to a value of another type", () => {
    const text = JString().$new("hello");
    expect(text).not.toEqual(text.$h);
    expect(text).not.toEqual({});
    expect({} as unknown).not.toEqual(text);
    expect(text).not.toEqual("hello");
  });

  it("should compare wrappers nested in values, and through the other matchers", () => {
    const a = JString().$new("a");
    const b = JString().$new("b");
    const sameAsA = Java.cast(a, Java.use("java.lang.Object"));
    expect({ value: a, list: [b] }).toEqual({ value: sameAsA, list: [b] });
    expect({ value: a }).not.toEqual({ value: b });
    expect({ value: a, extra: 1 }).toMatchObject({ value: sameAsA });
    expect({ value: a }).not.toMatchObject({ value: b });
    expect([a, b]).toContainEqual(sameAsA);
    expect([a]).not.toContainEqual(b);
    expect({ value: a }).toHaveProperty("value", sameAsA);
    const mock = fn();
    mock(a);
    expect(mock).toHaveBeenCalledWith(sameAsA);
    expect(mock).not.toHaveBeenCalledWith(b);
  });

  it("should name the objects in the diff of a failed comparison", () => {
    try {
      expect(JString().$new("left")).toEqual(JString().$new("right"));
    } catch (error) {
      const { expected, actual } = error as { expected?: string; actual?: string };
      expect([expected, actual]).toEqual(['java.lang.String "right"', 'java.lang.String "left"']);
      return;
    }
    throw new Error("expected the assertion to fail");
  });
});

export {};
