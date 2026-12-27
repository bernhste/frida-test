/// <reference types="../../../src/agent-runtime/globals.d.ts" />
describe("fridaTest.fn", () => {
  it("should track calls without an implementation", () => {
    const mock = fridaTest.fn();
    mock(1, "a");
    expect(mock).toHaveBeenCalledWith(1, "a");
    expect(mock.mock.calls.length).toBe(1);
  });

  it("should use the given implementation by default", () => {
    const mock = fridaTest.fn((a: number, b: number) => a + b);
    expect(mock(2, 3)).toBe(5);
  });

  it("should stub a return value with mockReturnValue", () => {
    const mock = fridaTest.fn().mockReturnValue(42);
    expect(mock()).toBe(42);
    expect(mock()).toBe(42);
  });

  it("should only apply mockReturnValueOnce for the next call", () => {
    const mock = fridaTest.fn().mockReturnValue(1).mockReturnValueOnce(99);
    expect(mock()).toBe(99);
    expect(mock()).toBe(1);
    expect(mock()).toBe(1);
  });

  it("should resolve with mockResolvedValue", async () => {
    const mock = fridaTest.fn().mockResolvedValue("done");
    await expect(mock()).resolves.toBe("done");
  });

  it("should reject with mockRejectedValue", async () => {
    const mock = fridaTest.fn().mockRejectedValue(new Error("boom"));
    await expect(mock()).rejects.toThrow("boom");
  });

  it("should return `this` with mockReturnThis", () => {
    const target = { mock: fridaTest.fn() };
    target.mock.mockReturnThis();
    expect(target.mock()).toBe(target);
  });

  it("should clear call history with mockClear but keep the implementation", () => {
    const mock = fridaTest.fn().mockReturnValue(7);
    mock();
    mock.mockClear();
    expect(mock.mock.calls.length).toBe(0);
    expect(mock()).toBe(7);
  });

  it("should drop the implementation with mockReset", () => {
    const mock = fridaTest.fn(() => 1);
    mock();
    mock.mockReset();
    expect(mock.mock.calls.length).toBe(0);
    expect(mock()).toBeUndefined();
  });

  it("should construct a class that is its implementation", () => {
    class Point {
      constructor(readonly x: number) {}
      double(): number {
        return this.x * 2;
      }
    }
    const mock = fridaTest.fn(Point as unknown as AnyFn);
    const point = new (mock as unknown as typeof Point)(2);
    expect(point).toBeInstanceOf(Point);
    expect(point.double()).toBe(4);
    expect(mock.mock.instances[0]).toBe(point);
    expect(mock).toHaveBeenCalledWith(2);
  });

  it("should pass the new object to a function that is its implementation", () => {
    const mock = fridaTest.fn(function (this: { x: number }, x: number) {
      this.x = x;
    });
    const instance = new (mock as unknown as new (x: number) => { x: number })(5);
    expect(instance.x).toBe(5);
    expect(mock.mock.instances[0]).toBe(instance);
  });

  it("should keep the results of recursive calls in the order of the calls", () => {
    const mock: Mock = fridaTest.fn((n: number): unknown => (n === 0 ? 0 : [n, mock(n - 1)][0]));
    mock(2);
    expect(mock.mock.calls).toEqual([[2], [1], [0]]);
    expect(mock.mock.results.map(({ value }) => value)).toEqual([2, 1, 0]);
  });

  it("should name the mock with mockName/getMockName", () => {
    const mock = fridaTest.fn().mockName("myMock");
    expect(mock.getMockName()).toBe("myMock");
  });
});

describe("toHaveBeenCalledTimes", () => {
  it("should count the number of calls", () => {
    const mock = fridaTest.fn();
    mock();
    mock();
    expect(mock).toHaveBeenCalledTimes(2);
    expect(mock).not.toHaveBeenCalledTimes(1);
  });
});

describe("toHaveBeenLastCalledWith", () => {
  it("should match only the most recent call", () => {
    const mock = fridaTest.fn();
    mock(1);
    mock(2);
    expect(mock).toHaveBeenLastCalledWith(2);
    expect(mock).not.toHaveBeenLastCalledWith(1);
  });
});

describe("toHaveBeenNthCalledWith", () => {
  it("should match the call at the given position", () => {
    const mock = fridaTest.fn();
    mock("a");
    mock("b");
    expect(mock).toHaveBeenNthCalledWith(1, "a");
    expect(mock).toHaveBeenNthCalledWith(2, "b");
  });
});
export {};
