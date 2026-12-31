import { describe, expect, it } from "vitest";
import { isAwsRuntime, isLoopbackUrl, localConfig, resolveRuntimeDataConfig } from "./client";
import { UnavailableError } from "./errors";

describe("data/client · configuración de runtime (local vs AWS)", () => {
  it("detecta correctamente hosts loopback y evita falsos positivos", () => {
    expect(isLoopbackUrl("http://localhost:3001")).toBe(true);
    expect(isLoopbackUrl("http://127.0.0.1:3001")).toBe(true);
    expect(isLoopbackUrl("http://api.localhost:3001")).toBe(true);
    expect(isLoopbackUrl("https://api.regrowcode.example")).toBe(false);
    expect(isLoopbackUrl("not-a-url")).toBe(false);
  });

  it("en modo local usa defaults loopback y marca local=false si se apunta a un host remoto", () => {
    expect(resolveRuntimeDataConfig({})).toEqual(localConfig());
    expect(
      resolveRuntimeDataConfig({
        AMPLIFY_BACKEND_URL: "https://api.regrowcode.example",
        AMPLIFY_BACKEND_PUBLISHABLE_KEY: "pk_live_12345678",
      }),
    ).toEqual({
      url: "https://api.regrowcode.example",
      publishableKey: "pk_live_12345678",
      local: false,
    });
  });

  it("en modo AWS falla cerrado ante ausencia, HTTP, loopback o clave local", () => {
    expect(isAwsRuntime({ AMPLIFY_RUNTIME: "aws" })).toBe(true);
    expect(isAwsRuntime({ AWS_LAMBDA_FUNCTION_NAME: "worker" })).toBe(true);
    expect(isAwsRuntime({})).toBe(false);

    expect(() => resolveRuntimeDataConfig({ AMPLIFY_RUNTIME: "aws" })).toThrow(UnavailableError);
    expect(() =>
      resolveRuntimeDataConfig({
        AMPLIFY_RUNTIME: "aws",
        AMPLIFY_BACKEND_URL: "https://127.0.0.1:3001",
        AMPLIFY_BACKEND_PUBLISHABLE_KEY: "pk_live_12345678",
      }),
    ).toThrow(UnavailableError);
    expect(() =>
      resolveRuntimeDataConfig({
        AMPLIFY_RUNTIME: "aws",
        AMPLIFY_BACKEND_URL: "http://api.regrowcode.example",
        AMPLIFY_BACKEND_PUBLISHABLE_KEY: "pk_live_12345678",
      }),
    ).toThrow(UnavailableError);
    expect(() =>
      resolveRuntimeDataConfig({
        AMPLIFY_RUNTIME: "aws",
        AMPLIFY_BACKEND_URL: "https://api.regrowcode.example",
        AMPLIFY_BACKEND_PUBLISHABLE_KEY: "hpk_v1.local",
      }),
    ).toThrow(UnavailableError);
    expect(
      resolveRuntimeDataConfig({
        AMPLIFY_RUNTIME: "aws",
        AMPLIFY_BACKEND_URL: "https://api.regrowcode.example",
        AMPLIFY_BACKEND_PUBLISHABLE_KEY: "pk_live_12345678",
      }),
    ).toEqual({
      url: "https://api.regrowcode.example",
      publishableKey: "pk_live_12345678",
      local: false,
    });
  });
});
