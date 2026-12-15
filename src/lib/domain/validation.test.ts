import { describe, expect, it } from "vitest";
import {
  normalizeDomain,
  validateCampaignInput,
  validateIdempotencyKey,
  validateProspectInput,
  ValidationError,
} from "./validation";

describe("validateIdempotencyKey", () => {
  it("acepta claves válidas", () => {
    expect(validateIdempotencyKey("run-123")).toBe("run-123");
    expect(validateIdempotencyKey("a")).toBe("a");
    expect(validateIdempotencyKey("A1._-x")).toBe("A1._-x");
  });

  it("rechaza claves inválidas", () => {
    expect(() => validateIdempotencyKey("")).toThrow(ValidationError);
    expect(() => validateIdempotencyKey("con espacio")).toThrow(ValidationError);
    expect(() => validateIdempotencyKey("-empieza-mal")).toThrow(ValidationError);
    expect(() => validateIdempotencyKey("a".repeat(201))).toThrow(ValidationError);
    expect(() => validateIdempotencyKey(123 as unknown as string)).toThrow(ValidationError);
  });
});

describe("normalizeDomain", () => {
  it("normaliza dominio a minúsculas sin esquema ni ruta", () => {
    expect(normalizeDomain("https://www.Example.com/path?q=1#frag")).toBe(
      "www.example.com",
    );
    expect(normalizeDomain("Example.COM")).toBe("example.com");
    expect(normalizeDomain("http://example.com")).toBe("example.com");
  });

  it("rechaza dominios inválidos", () => {
    expect(() => normalizeDomain("")).toThrow(ValidationError);
    expect(() => normalizeDomain("sin-punto")).toThrow(ValidationError);
    expect(() => normalizeDomain("a..b.com")).toThrow(ValidationError);
    expect(() => normalizeDomain(42 as unknown as string)).toThrow(ValidationError);
  });
});

describe("validateCampaignInput", () => {
  const base = {
    name: "Agencias ES",
    sector: "desarrollo-web",
    market: "ES",
    query: "agencias digitales",
    maxResults: 20,
    enabled: true,
  };

  it("acepta una campaña válida", () => {
    const out = validateCampaignInput(base);
    expect(out.maxResults).toBe(20);
    expect(out.enabled).toBe(true);
  });

  it("recorta espacios y exige longitudes", () => {
    expect(validateCampaignInput({ ...base, name: "  x  " }).name).toBe("x");
    expect(() => validateCampaignInput({ ...base, name: "" })).toThrow(ValidationError);
    expect(() => validateCampaignInput({ ...base, maxResults: 0 })).toThrow(ValidationError);
    expect(() => validateCampaignInput({ ...base, maxResults: 1001 })).toThrow(ValidationError);
    expect(() => validateCampaignInput({ ...base, maxResults: 1.5 })).toThrow(ValidationError);
  });

  it("rechaza no-objetos", () => {
    expect(() => validateCampaignInput(null)).toThrow(ValidationError);
    expect(() => validateCampaignInput("x")).toThrow(ValidationError);
  });
});

describe("validateProspectInput", () => {
  it("acepta un prospecto válido y normaliza el dominio", () => {
    const out = validateProspectInput({
      normalizedDomain: "Example.com",
      name: "  Acme SL  ",
      status: "new",
    });
    expect(out.normalizedDomain).toBe("example.com");
    expect(out.name).toBe("Acme SL");
    expect(out.status).toBe("new");
  });

  it("rechaza score fuera de rango", () => {
    expect(() =>
      validateProspectInput({ normalizedDomain: "a.com", name: "x", score: 101 }),
    ).toThrow(ValidationError);
    expect(() =>
      validateProspectInput({ normalizedDomain: "a.com", name: "x", score: -1 }),
    ).toThrow(ValidationError);
  });

  it("rechaza estados inválidos", () => {
    expect(() =>
      validateProspectInput({ normalizedDomain: "a.com", name: "x", status: "bogus" }),
    ).toThrow(ValidationError);
  });
});
