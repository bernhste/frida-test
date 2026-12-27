/// <reference types="../../../src/agent-runtime/globals.d.ts" />
describe("Exception", () => {
  describe("toThrow", () => {
    it("should pass when function throws with matching Error instance", () => {
      expect(() => {
        throw new Error("boom");
      }).toThrow(new Error("boom"));
    });

    it("should pass when function throws with matching sub-message", () => {
      expect(() => {
        throw new Error("zapp boom zoink");
      }).toThrow("boom");
    });

    it("should pass when function throws any error without matcher", () => {
      expect(() => {
        throw new Error("anything");
      }).toThrow();
    });

    it("should reject when message does not match", () => {
      expect(() => {
        expect(() => {
          throw new Error("cholula");
        }).toThrow("chipotle");
      }).toThrow();
    });

    it("should match an Error instance argument by message only, regardless of the thrown error's type", () => {
      expect(() => {
        throw new Error("boom");
      }).toThrow(new TypeError("boom"));
    });

    it("should match a thrown error's message against a regular expression", () => {
      expect(() => {
        throw new Error("zapp boom zoink");
      }).toThrow(/^zapp/);
    });

    it("should give the same answer every time for a global or sticky regular expression", () => {
      for (const pattern of [/zapp/g, /zapp/y]) {
        const thrower = () => {
          throw new Error("zapp");
        };
        expect(thrower).toThrow(pattern);
        expect(thrower).toThrow(pattern);
        expect(() => expect(thrower).not.toThrow(pattern)).toThrow("not to throw");
      }
    });

    it("should reject when the message does not match the regular expression", () => {
      expect(() => {
        expect(() => {
          throw new Error("cholula");
        }).toThrow(/chipotle/);
      }).toThrow();
    });

    it("should match when the thrown error is an instance of the given class", () => {
      expect(() => {
        throw new TypeError("boom");
      }).toThrow(TypeError);
    });

    it("should reject when the thrown error is not an instance of the given class", () => {
      expect(() => {
        expect(() => {
          throw new Error("boom");
        }).toThrow(TypeError);
      }).toThrow();
    });

    it("should reject when function does not throw", () => {
      expect(() => {
        expect(() => {
          return 42;
        }).toThrow();
      }).toThrow();
    });

    it("should match a thrown non-Error primitive against a string matcher", () => {
      expect(() => {
        throw 1337;
      }).toThrow("1337");
    });

    it("should reject a non-Error thrown value matched against an Error instance", () => {
      expect(() => {
        expect(() => {
          throw "just a string";
        }).toThrow(new Error("just a string"));
      }).toThrow();
    });

    it("should reject when async function is passed instead of sync", () => {
      expect(() => {
        expect(async () => {
          throw new Error("boom");
        }).toThrow();
      }).toThrow(".rejects");
    });

    it("should not leave a rejected promise-like return value unhandled while redirecting to .rejects", async () => {
      let thenWasCalled = false;
      const rejectingThenable = {
        then(_onFulfilled: (value: unknown) => void, onRejected?: (reason: unknown) => void): void {
          thenWasCalled = true;
          onRejected?.(new Error("boom"));
        },
      };

      expect(() => {
        expect(() => rejectingThenable).toThrow();
      }).toThrow(".rejects");

      // Drain microtasks so Promise.resolve(rejectingThenable) adopts it.
      await Promise.resolve();
      await Promise.resolve();

      expect(thenWasCalled).toBeTruthy();
    });
  });
});

export {};
