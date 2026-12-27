/// <reference types="../../../src/agent-runtime/globals.d.ts" />
describe("Promise modifiers", () => {
  describe("resolves", () => {
    it("should pass when the resolved value matches", async () => {
      await expect(new Promise((resolve) => setTimeout(() => resolve(42), 10))).resolves.toBe(42);
    });

    it("should reject a value mismatch", async () => {
      await expect(expect(new Promise((resolve) => setTimeout(() => resolve("foo"), 10))).resolves.toBe("bar")).rejects.toThrow();
    });

    it("should reject when the promise actually rejects", async () => {
      await expect(expect(new Promise((_, reject) => setTimeout(() => reject("error"), 10))).resolves.toBeDefined()).rejects.toThrow();
    });

    it("should match against an object with toEqual", async () => {
      await expect(new Promise((resolve) => setTimeout(() => resolve({ id: 1, name: "test" }), 10))).resolves.toEqual({ id: 1, name: "test" });
    });

    it("should reject an object value mismatch", async () => {
      await expect(expect(new Promise((resolve) => setTimeout(() => resolve({ id: 1 }), 10))).resolves.toEqual({ id: 2 })).rejects.toThrow();
    });

    it("should support .not", async () => {
      await expect(new Promise((resolve) => setTimeout(() => resolve(42), 10))).resolves.not.toBe(43);
    });

    it("should fail clearly when used on a value that is not a Promise", async () => {
      await expect(expect(42).resolves.toBe(42)).rejects.toThrow();
    });
  });

  describe("an assertion that fails and is left to the test", () => {
    const failing = () => expect(new Promise((resolve) => setTimeout(() => resolve(1), 5))).resolves.toBe(2);
    const ignore = () => {};

    it("should not fail it when it is caught", async () => {
      await failing().catch(ignore);
      await failing().finally(ignore).catch(ignore);
      try {
        await failing();
      } catch {}
    });

    it("should not fail it when it is awaited later", async () => {
      const assertion = failing();
      await new Promise((resolve) => setTimeout(resolve, 20));
      await expect(assertion).rejects.toThrow("Expected 1 to be 2");
    });

    it("should not fail it when it is given to a method of Promise, or returned by a function", async () => {
      await Promise.all([failing(), failing()]).catch(ignore);
      await Promise.race([failing()]).catch(ignore);
      await Promise.allSettled([failing()]);
      await (async () => failing())().catch(ignore);
    });

    it("should be an ordinary promise", async () => {
      const assertion = expect(Promise.resolve(1)).resolves.toBe(1);
      expect(assertion).toBeInstanceOf(Promise);
      expect(assertion.then(ignore).constructor).toBe(Promise);
      expect(await assertion).toBeUndefined();
    });
  });

  describe("without a matcher", () => {
    it("should fail at once and say that a matcher is missing", async () => {
      const never = new Promise(() => {});
      const awaitOf = async (assertion: unknown) => await assertion;
      await expect(awaitOf(expect(never).resolves)).rejects.toThrow("Expected a matcher after .resolves");
      await expect(awaitOf(expect(never).rejects.not)).rejects.toThrow("Expected a matcher after .rejects");
    });
  });

  describe("rejects", () => {
    it("should pass when a promise rejects", async () => {
      await expect(new Promise((_, reject) => setTimeout(() => reject("error"), 10))).rejects.toBeDefined();
    });

    it("should pass when the rejection message matches", async () => {
      await expect(new Promise((_, reject) => setTimeout(() => reject("bad pointer dereference"), 10))).rejects.toThrow("bad pointer");
    });

    it("should reject a message mismatch", async () => {
      await expect(expect(new Promise((_, reject) => setTimeout(() => reject("cholula"), 10))).rejects.toThrow("chipotle")).rejects.toThrow();
    });

    it("should reject a non-rejecting promise", async () => {
      await expect(expect(new Promise((resolve) => setTimeout(() => resolve(42), 10))).rejects.toBeDefined()).rejects.toThrow();
    });

    it("should match against a rejection value", async () => {
      await expect(new Promise((_, reject) => setTimeout(() => reject("boom"), 10))).rejects.toThrow("boom");
    });

    it("should reject a value mismatch", async () => {
      await expect(expect(new Promise((_, reject) => setTimeout(() => reject("boom"), 10))).rejects.toThrow("different")).rejects.toThrow();
    });

    it("should support .not", async () => {
      await expect(new Promise((_, reject) => setTimeout(() => reject("boom"), 10))).rejects.not.toThrow("different");
    });

    it("should fail clearly when used on a value that is not a Promise", async () => {
      await expect(expect(42).rejects.toBeDefined()).rejects.toThrow();
    });
  });
});

export {};
