import { describe, expect, it } from "vitest";
import { deterministicIdempotencyKey, generateIdempotencyKey } from "./idempotency";
import { validateIdempotencyKey } from "./validation";

describe("idempotency", () => {
  it("genera claves válidas y únicas", () => {
    const a = generateIdempotencyKey();
    const b = generateIdempotencyKey("campaña");
    expect(a).not.toBe(b);
    expect(() => validateIdempotencyKey(a)).not.toThrow();
    expect(() => validateIdempotencyKey(b)).not.toThrow();
  });

  it("genera claves deterministas a partir de un seed", () => {
    expect(deterministicIdempotencyKey("seed-a-1")).toBe(
      deterministicIdempotencyKey("seed-a-1"),
    );
    expect(() => validateIdempotencyKey(deterministicIdempotencyKey("Seed A #1"))).not.toThrow();
  });
});
