import { describe, expect, it, vi } from "vitest";
import { UnavailableError } from "@/lib/data/errors";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

import { dataConfig } from "./session";

describe("dashboard/session · dataConfig (fail-closed en AWS)", () => {
  it("usa configuración local por defecto fuera de AWS", () => {
    expect(dataConfig({})).toEqual({
      url: "http://localhost:3001",
      publishableKey: "hpk_v1.local",
      local: true,
    });
  });

  it("falla cerrado en AWS ante configuración ausente, loopback o clave local", () => {
    expect(() => dataConfig({ AMPLIFY_RUNTIME: "aws" })).toThrow(UnavailableError);
    expect(() =>
      dataConfig({
        AMPLIFY_RUNTIME: "aws",
        AMPLIFY_BACKEND_URL: "http://localhost:3001",
        AMPLIFY_BACKEND_PUBLISHABLE_KEY: "pk_live_12345678",
      }),
    ).toThrow(UnavailableError);
    expect(() =>
      dataConfig({
        AMPLIFY_RUNTIME: "aws",
        AMPLIFY_BACKEND_URL: "https://api.regrowcode.example",
        AMPLIFY_BACKEND_PUBLISHABLE_KEY: "hpk_v1.local",
      }),
    ).toThrow(UnavailableError);
  });

  it("devuelve local=false en AWS con URL HTTPS no loopback y clave válida", () => {
    expect(
      dataConfig({
        AMPLIFY_RUNTIME: "aws",
        AMPLIFY_BACKEND_URL: "https://api.regrowcode.example",
        AMPLIFY_BACKEND_PUBLISHABLE_KEY: "pk_live_real_branch_key",
      }),
    ).toEqual({
      url: "https://api.regrowcode.example",
      publishableKey: "pk_live_real_branch_key",
      local: false,
    });
  });
});
