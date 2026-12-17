import { randomBytes } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { signHunterRequest } from "./hunter-authority";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it("fails closed without a configured server key or verified user", () => {
  vi.stubEnv("HUNTER_RPC_KEY", undefined);
  expect(() => signHunterRequest("synthetic-user", ["start"])).toThrow(/no configurada/u);
  vi.stubEnv("HUNTER_RPC_KEY", "invalid");
  expect(() => signHunterRequest("synthetic-user", ["start"])).toThrow(/no configurada/u);
  expect(() => signHunterRequest(undefined, ["start"])).toThrow(/sin permiso/u);
});

it("binds proofs to expiry, authenticated user, operation and exact payload", () => {
  const key = randomBytes(32).toString("hex");
  vi.stubEnv("HUNTER_RPC_KEY", key);
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  const fields = ["finish", "synthetic-org", "run", "claim", "-", "[]"];
  const proof = signHunterRequest("synthetic-user", fields);
  expect(proof).toEqual({ p_expires: 1_800_000_030, p_mac: expect.stringMatching(/^[a-f0-9]{64}$/u) });
  expect(signHunterRequest("synthetic-user", fields)).toEqual(proof);
  expect(signHunterRequest("other-user", fields).p_mac).not.toBe(proof.p_mac);
  expect(signHunterRequest("synthetic-user", ["start", ...fields.slice(1)]).p_mac).not.toBe(proof.p_mac);
  expect(signHunterRequest("synthetic-user", [...fields.slice(0, -1), "[ ]"]).p_mac).not.toBe(proof.p_mac);
  vi.setSystemTime(1_800_000_001_000);
  expect(signHunterRequest("synthetic-user", fields).p_mac).not.toBe(proof.p_mac);
});
