/// <reference types="../../../../../src/agent-runtime/globals.d.ts" />
describe("unusable message", () => {
  it("sends a message that is nested too deeply", async () => {
    console.log(`target pid ${Process.id}`);
    const depth = 20_000;
    // Built as text, as JSON.stringify() of the agent can't nest that deeply either.
    const extra = "[".repeat(depth) + "]".repeat(depth);
    (globalThis as unknown as { _send(message: string, data: null): void })._send(
      `{"type":"send","payload":{"type":"test-suite-started","name":"s","extra":${extra}}}`,
      null,
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 20_000));
  }, 30_000);
});

export {};
