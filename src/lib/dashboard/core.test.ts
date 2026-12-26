/**
 * REG-51 · Tests unitarios del núcleo del dashboard (sin stack, sin red).
 *
 * Cubre la lógica pura de seguridad de `core.ts`: claims de sesión, cookies
 * seguras, paginación acotada, saneado de búsqueda, validación estricta de
 * las entradas de las acciones, verificación de origen, limitador de intentos
 * y traducción de errores a la allowlist pública.
 */

import { describe, expect, it } from "vitest";
import {
  LOGIN_MAX_ATTEMPTS,
  FixedWindowLimiter,
  SessionRequiredError,
  clearedSessionCookieSpec,
  decodeSessionClaims,
  loginAttemptKey,
  pageInfo,
  parsePageParams,
  parseProspectStatusFilter,
  parseSignals,
  requestHost,
  sameOrigin,
  sanitizeSearchTerm,
  sessionCookieSpec,
  toActionFailure,
  validateAnalyzeProspectInput,
  validateLoginInput,
  validateReviewDraftInput,
  validateRunProspectSearchInput,
  type SessionCookieSpec,
} from "./core";
import {
  ConflictError,
  DomainError,
  ForbiddenError,
  NotFoundError,
  RateLimitedError,
  UnavailableError,
} from "@/lib/data/errors";
import { ValidationError } from "@/lib/domain/validation";

// --- helpers --------------------------------------------------------------

/**
 * Serializador REAL de cookies de Next: la MISMA clase (`ResponseCookies`)
 * que `next/headers` usa para materializar Set-Cookie. Si Next reubica el
 * módulo interno, este helper falla ruidosamente en lugar de saltarse la
 * regresión (nunca se degrada a un mock).
 */
const { ResponseCookies } = (await import("next/dist/compiled/@edge-runtime/cookies")) as {
  ResponseCookies: new (headers: Headers) => {
    set(spec: SessionCookieSpec): unknown;
  };
};

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

/** JWT sintético con estructura real (header.payload.signature). */
function fakeJwt(claims: Record<string, unknown>, nowSeconds = 1_000_000): string {
  return [
    b64url({ alg: "HS256", typ: "JWT" }),
    b64url({ iat: nowSeconds, sub: "user-123", email: "a@example.test", name: "A", ...claims }),
    "sig",
  ].join(".");
}

// --- sesión ---------------------------------------------------------------

describe("decodeSessionClaims", () => {
  it("decodifica claims válidos (sub, email, name, exp, iat)", () => {
    const token = fakeJwt({ exp: 1_000_900 });
    const claims = decodeSessionClaims(token, 1_000_000);
    expect(claims).not.toBeNull();
    expect(claims).toMatchObject({
      userId: "user-123",
      email: "a@example.test",
      name: "A",
      issuedAt: 1_000_000,
      expiresAt: 1_000_900,
    });
  });

  it("rechaza token caducado", () => {
    const token = fakeJwt({ exp: 1_000_899 });
    expect(decodeSessionClaims(token, 1_000_900)).toBeNull();
  });

  it("rechaza exp-iat mayor que el techo de sesión", () => {
    expect(decodeSessionClaims(fakeJwt({ exp: 1_000_000 + 9 * 60 * 60 }), 1_000_000)).toBeNull();
  });

  it("rechaza estructuras malformadas", () => {
    expect(decodeSessionClaims("", 0)).toBeNull();
    expect(decodeSessionClaims("abc", 0)).toBeNull();
    expect(decodeSessionClaims("a.b", 0)).toBeNull();
    expect(decodeSessionClaims("a..c", 0)).toBeNull();
    expect(decodeSessionClaims(`${b64url({})}.no-json.sig`, 0)).toBeNull();
  });

  it("rechaza claims con tipos inesperados", () => {
    expect(decodeSessionClaims(fakeJwt({ sub: 42, exp: 1_000_900 }), 0)).toBeNull();
    expect(decodeSessionClaims(fakeJwt({ exp: "900" }), 0)).toBeNull();
    expect(decodeSessionClaims(fakeJwt({ exp: 1_000_900, iat: 1.5 }), 0)).toBeNull();
  });

  it("tolera claims de display ausentes (email/name opcionales)", () => {
    const token = [
      b64url({ alg: "HS256" }),
      b64url({ iat: 1_000_000, sub: "u1", exp: 1_000_900 }),
      "s",
    ].join(".");
    expect(decodeSessionClaims(token, 1_000_000)).toMatchObject({
      userId: "u1",
      email: null,
      name: null,
    });
  });
});

describe("cookies de sesión", () => {
  const claims = decodeSessionClaims(fakeJwt({ exp: 1_000_900 }), 1_000_000)!;

  it("construye la cookie con forma PLANA (ResponseCookie de Next) y banderas completas", () => {
    const spec = sessionCookieSpec("tok", claims, true);
    // REGRESIÓN QA REG-51: la firma de `cookies().set(options)` de Next es
    // PLANA. Un objeto `{name, value, options:{...}}` compila pero Next
    // ignora el bloque anidado: la cookie se escribiría SIN HttpOnly
    // (JWT legible por JS) y sin TTL/path. Este test exige la forma plana.
    expect(Object.keys(spec).sort()).toEqual(
      ["httpOnly", "maxAge", "name", "path", "sameSite", "secure", "value"].sort(),
    );
    expect(spec).toEqual({
      name: "rgw_session",
      value: "tok",
      httpOnly: true,
      sameSite: "lax",
      secure: true,
      path: "/",
      maxAge: 900,
    });
    expect(spec).not.toHaveProperty("options");
  });

  it("el TTL se acota al suelo y al techo del contrato", () => {
    const corto = decodeSessionClaims(fakeJwt({ exp: 1_000_010 }), 1_000_000)!;
    expect(sessionCookieSpec("t", corto, false).maxAge).toBe(60);
    const largo = decodeSessionClaims(fakeJwt({ exp: 1_000_000 + 9 * 60 * 60 }), 1_000_000);
    expect(largo).toBeNull(); // el techo se valida ya en los claims
    const maximo = decodeSessionClaims(fakeJwt({ exp: 1_000_000 + 8 * 60 * 60 }), 1_000_000)!;
    expect(sessionCookieSpec("t", maximo, false).maxAge).toBe(8 * 60 * 60);
  });

  it("la cookie de baja usa el MISMO nombre/path con maxAge 0 y sin bloque anidado", () => {
    expect(clearedSessionCookieSpec(false)).toEqual({
      name: "rgw_session",
      value: "",
      httpOnly: true,
      sameSite: "lax",
      secure: false,
      path: "/",
      maxAge: 0,
    });
    expect(clearedSessionCookieSpec(true)).not.toHaveProperty("options");
  });
});

describe("serialización REAL de la cookie (ResponseCookies de Next)", () => {

  function serialize(spec: SessionCookieSpec): string[] {
    const headers = new Headers();
    new ResponseCookies(headers).set(spec);
    return headers.getSetCookie();
  }

  it("Set-Cookie incluye HttpOnly, SameSite=Lax, Path=/ y Max-Age (sesión)", () => {
    const claims = decodeSessionClaims(fakeJwt({ exp: 1_000_900 }), 1_000_000)!;
    const [setCookie] = serialize(sessionCookieSpec("jwt-value-no-imprimir", claims, false));
    expect(setCookie).toBeDefined();
    // Atributos obligatorios, en cualquier orden, sin exponer el valor.
    expect(setCookie).toMatch(/^rgw_session=[^;]+/u);
    expect(setCookie).toMatch(/;\s*HttpOnly(?:;|$)/u);
    expect(setCookie).toMatch(/;\s*SameSite=Lax(?:;|$)/iu);
    expect(setCookie).toMatch(/;\s*Path=\/(?:;|$)/u);
    expect(setCookie).toMatch(/;\s*Max-Age=900(?:;|$)/u);
    // Sin Secure en desarrollo (loopback http).
    expect(setCookie).not.toMatch(/Secure/u);
  });

  it("en producción añade Secure", () => {
    const claims = decodeSessionClaims(fakeJwt({ exp: 1_000_900 }), 1_000_000)!;
    const [setCookie] = serialize(sessionCookieSpec("x", claims, true));
    expect(setCookie).toMatch(/;\s*Secure(?:;|$)/u);
    expect(setCookie).toMatch(/;\s*HttpOnly(?:;|$)/u);
  });

  it("logout elimina de forma efectiva: Max-Age=0 con el mismo nombre y Path=/", () => {
    const [setCookie] = serialize(clearedSessionCookieSpec(true));
    expect(setCookie).toMatch(/^rgw_session=;?/u);
    expect(setCookie).toMatch(/;\s*Max-Age=0(?:;|$)/u);
    expect(setCookie).toMatch(/;\s*Path=\/(?:;|$)/u);
    expect(setCookie).toMatch(/;\s*HttpOnly(?:;|$)/u);
    // Eliminación efectiva en el mismo jar: tras aplicar alta y baja, el
    // valor accesible por JS (sin HttpOnly) no existe.
    const headers = new Headers();
    const jar = new ResponseCookies(headers);
    jar.set(sessionCookieSpec("jwt-value-no-imprimir", decodeSessionClaims(fakeJwt({ exp: 1_000_900 }), 1_000_000)!, false));
    jar.set(clearedSessionCookieSpec(false));
    const readable = headers.getSetCookie().every((c) => c.includes("HttpOnly"));
    expect(readable).toBe(true);
  });
});

// --- paginación -----------------------------------------------------------

describe("parsePageParams / pageInfo", () => {
  it("defaults del contrato", () => {
    expect(parsePageParams()).toEqual({ page: 1, pageSize: 20, limit: 20, offset: 0 });
    expect(parsePageParams({ page: "abc", pageSize: "x" })).toEqual({
      page: 1,
      pageSize: 20,
      limit: 20,
      offset: 0,
    });
  });

  it("acepta strings de searchParams y calcula el offset", () => {
    expect(parsePageParams({ page: "3", pageSize: "10" })).toEqual({
      page: 3,
      pageSize: 10,
      limit: 10,
      offset: 20,
    });
  });

  it("acota extremos defensivos", () => {
    expect(parsePageParams({ page: 0, pageSize: 0 })).toEqual({
      page: 1,
      pageSize: 1,
      limit: 1,
      offset: 0,
    });
    expect(parsePageParams({ page: 99_999_999, pageSize: 99_999 }).pageSize).toBe(100);
    expect(parsePageParams({ page: 99_999_999 }).page).toBe(10_000);
  });

  it("pageInfo deriva hasNext/hasPrev/pageCount", () => {
    const resolved = { page: 2, pageSize: 10, limit: 10, offset: 10 };
    expect(pageInfo(resolved, 25)).toEqual({
      page: 2,
      pageSize: 10,
      total: 25,
      pageCount: 3,
      hasPrev: true,
      hasNext: true,
    });
    expect(pageInfo({ ...resolved, page: 3 }, 25).hasNext).toBe(false);
    expect(pageInfo({ ...resolved, page: 1 }, 0).hasPrev).toBe(false);
  });
});

// --- filtros --------------------------------------------------------------

describe("filtros de lista", () => {
  it("status válido pasa; cualquier otro valor cae en all", () => {
    expect(parseProspectStatusFilter("scored")).toBe("scored");
    expect(parseProspectStatusFilter("all")).toBe("all");
    expect(parseProspectStatusFilter("nuevo")).toBe("all");
    expect(parseProspectStatusFilter(null)).toBe("all");
    expect(parseProspectStatusFilter({})).toBe("all");
  });

  it("sanitiza términos de búsqueda: sin comodines ni sintaxis de filtro", () => {
    expect(sanitizeSearchTerm("  Acme%_Demo*  ")).toBe("Acme Demo");
    expect(sanitizeSearchTerm("a,b)c")).toBe("a b c");
    expect(sanitizeSearchTerm("estudio  lumen")).toBe("estudio lumen");
    expect(sanitizeSearchTerm("x")).toBeUndefined();
    expect(sanitizeSearchTerm("")).toBeUndefined();
    expect(sanitizeSearchTerm(42)).toBeUndefined();
    expect(sanitizeSearchTerm("x".repeat(150))).toBeUndefined();
  });
});

describe("parseSignals (columna Señales)", () => {
  it("reconoce las señales oficiales presentes", () => {
    expect(
      parseSignals([
        { signal: "intent", reason: "x", points: 40, evidenceId: "e1" },
        { signal: "fit", reason: "y", points: 30, evidenceId: "e2" },
      ]),
    ).toEqual({ intent: true, fit: true, contact: false });
    expect(parseSignals([{ signal: "contact" }, { signal: "intent" }])).toEqual({
      intent: true,
      fit: false,
      contact: true,
    });
  });

  it("contenido corrupto, desconocido o ausente se trata como sin señales", () => {
    expect(parseSignals(null)).toEqual({ intent: false, fit: false, contact: false });
    expect(parseSignals("no-array")).toEqual({ intent: false, fit: false, contact: false });
    expect(parseSignals([{ reason: "sin signal" }, 42, null])).toEqual({
      intent: false,
      fit: false,
      contact: false,
    });
    expect(parseSignals([{ signal: "otra-cosa" }])).toEqual({ intent: false, fit: false, contact: false });
  });
});

// --- validación de acciones -----------------------------------------------

describe("validateLoginInput", () => {
  it("acepta el DTO del formulario (con remember opcional)", () => {
    expect(validateLoginInput({ email: " A@Example.test ", password: " secreto ", remember: true })).toEqual({
      email: "a@example.test",
      password: " secreto ",
    });
    expect(validateLoginInput({ email: "a@example.test", password: "s" })).toEqual({
      email: "a@example.test",
      password: "s",
    });
  });

  it("rechaza claves extra, email/password inválidos y remember no boolean", () => {
    expect(() => validateLoginInput({ email: "a@b.test", password: "x", orgId: "..." })).toThrow(ValidationError);
    expect(() => validateLoginInput({ email: "no-email", password: "x" })).toThrow(ValidationError);
    expect(() => validateLoginInput({ email: "a@b.test", password: "" })).toThrow(ValidationError);
    expect(() => validateLoginInput({ email: "a@b.test", password: "x", remember: "yes" })).toThrow(ValidationError);
    expect(() => validateLoginInput(null)).toThrow(ValidationError);
    expect(() => validateLoginInput("str")).toThrow(ValidationError);
  });
});

describe("validateRunProspectSearchInput", () => {
  it("valida UUID + clave de idempotencia", () => {
    const campaignId = "AAAAAAAA-0000-0000-0000-000000000001";
    expect(validateRunProspectSearchInput({ campaignId, idempotencyKey: "web-abc" })).toEqual({
      campaignId: campaignId.toLowerCase(),
      idempotencyKey: "web-abc",
    });
  });

  it("rechaza UUID malformado, clave inválida y claves extra", () => {
    expect(() => validateRunProspectSearchInput({ campaignId: "no-uuid", idempotencyKey: "k" })).toThrow(ValidationError);
    expect(() => validateRunProspectSearchInput({ campaignId: "aaaaaaaa-0000-0000-0000-000000000001", idempotencyKey: " a;--" })).toThrow(
      ValidationError,
    );
    expect(() =>
      validateRunProspectSearchInput({ campaignId: "aaaaaaaa-0000-0000-0000-000000000001", idempotencyKey: "k", prospectId: "x" }),
    ).toThrow(ValidationError);
  });
});

describe("validateAnalyzeProspectInput", () => {
  it("valida prospectId + clave; rechaza extras y UUID inválido", () => {
    const prospectId = "eeeeeeee-0000-0000-0000-000000000001";
    expect(validateAnalyzeProspectInput({ prospectId, idempotencyKey: "k1" })).toEqual({
      prospectId,
      idempotencyKey: "k1",
    });
    expect(() => validateAnalyzeProspectInput({ prospectId, idempotencyKey: "k", draftId: "y" })).toThrow(ValidationError);
    expect(() => validateAnalyzeProspectInput({ prospectId: 1, idempotencyKey: "k" })).toThrow(ValidationError);
  });
});

describe("validateReviewDraftInput", () => {
  it("solo approved/rejected; UUID obligatorio; sin claves extra", () => {
    const draftId = "99999999-0000-0000-0000-000000000001";
    expect(validateReviewDraftInput({ draftId, decision: "approved" })).toEqual({ draftId, decision: "approved" });
    expect(validateReviewDraftInput({ draftId, decision: "rejected" })).toEqual({ draftId, decision: "rejected" });
    expect(() => validateReviewDraftInput({ draftId, decision: "reopened" })).toThrow(ValidationError);
    expect(() => validateReviewDraftInput({ draftId, decision: "approved", owner: true })).toThrow(ValidationError);
    expect(() => validateReviewDraftInput({ draftId: "x", decision: "approved" })).toThrow(ValidationError);
  });
});

// --- origen ---------------------------------------------------------------

describe("verificación de origen", () => {
  it("sin Origin no se rechaza (protección base de Next.js activa)", () => {
    expect(sameOrigin(null, "app.example")).toBe(true);
  });

  it("origen coincidente pasa; distinto o malformado falla", () => {
    expect(sameOrigin("https://app.example", "app.example")).toBe(true);
    expect(sameOrigin("http://app.example:3000", "app.example:3000")).toBe(true);
    expect(sameOrigin("https://evil.example", "app.example")).toBe(false);
    expect(sameOrigin("::not-a-url::", "app.example")).toBe(false);
    expect(sameOrigin("https://app.example", null)).toBe(false);
  });

  it("requestHost prefiere x-forwarded-host saneado y cae al host", () => {
    expect(requestHost("app.example, other", "fallback")).toBe("app.example");
    expect(requestHost("  ", "fallback")).toBe("fallback");
    expect(requestHost(null, "fallback")).toBe("fallback");
    expect(requestHost(null, null)).toBeNull();
  });
});

// --- rate limiting --------------------------------------------------------

describe("FixedWindowLimiter", () => {
  function fakeClock(start: number) {
    let now = start;
    return { now: () => now, advance: (ms: number) => (now += ms) };
  }

  it("permite hasta max intentos y bloquea el resto de la ventana", () => {
    const clock = fakeClock(0);
    const limiter = new FixedWindowLimiter(3, 60_000, clock);
    expect(limiter.attempt("k").allowed).toBe(true);
    expect(limiter.attempt("k").allowed).toBe(true);
    expect(limiter.attempt("k").allowed).toBe(true);
    const blocked = limiter.attempt("k");
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBeGreaterThan(0);
    expect(blocked.retryAfterMs).toBeLessThanOrEqual(60_000);
  });

  it("ventanas nuevas liberan; claves distintas no interfieren", () => {
    const clock = fakeClock(0);
    const limiter = new FixedWindowLimiter(1, 60_000, clock);
    expect(limiter.attempt("k").allowed).toBe(true);
    expect(limiter.attempt("k").allowed).toBe(false);
    expect(limiter.attempt("otra").allowed).toBe(true);
    clock.advance(60_001);
    expect(limiter.attempt("k").allowed).toBe(true);
  });

  it("reset libera la clave exacta (login correcto)", () => {
    const clock = fakeClock(0);
    const limiter = new FixedWindowLimiter(1, 60_000, clock);
    expect(limiter.attempt("k").allowed).toBe(true);
    limiter.reset("k");
    expect(limiter.attempt("k").allowed).toBe(true);
  });

  it("poda perezosa acota la memoria con muchas claves expiradas", () => {
    const clock = fakeClock(0);
    const limiter = new FixedWindowLimiter(LOGIN_MAX_ATTEMPTS, 1_000, clock);
    for (let i = 0; i < 300; i++) limiter.attempt(`k${i}`);
    clock.advance(2_000);
    limiter.attempt("fresh"); // dispara la poda
    // No podemos inspeccionar el tamaño privado, pero la poda no debe romper
    // el comportamiento: las claves expiradas vuelven a estar disponibles.
    expect(limiter.attempt("k0").allowed).toBe(true);
  });

  it("loginAttemptKey hashea IP+email (sin PII en claro)", () => {
    const a = loginAttemptKey("203.0.113.7, 10.0.0.1", "User@Example.test");
    const b = loginAttemptKey("203.0.113.7", "user@example.test");
    const c = loginAttemptKey("198.51.100.9", "user@example.test");
    expect(a).toBe(b); // misma IP (primer token) + mismo email normalizado
    expect(a).not.toBe(c); // IP distinta
    expect(a).toMatch(/^[a-f0-9]{64}$/u);
    expect(a).not.toContain("example"); // el email no viaja en claro
    expect(loginAttemptKey(null, "user@example.test")).toMatch(/^[a-f0-9]{64}$/u);
  });
});

// --- mapeo de errores -----------------------------------------------------

describe("toActionFailure", () => {
  it.each([
    [new SessionRequiredError(), "UNAUTHORIZED"],
    [new ValidationError("x", "m"), "VALIDATION"],
    [new ForbiddenError("detalles internos"), "FORBIDDEN"],
    [new NotFoundError("detalles internos"), "NOT_FOUND"],
    [new ConflictError("ya existe una ejecución activa"), "CONFLICT"],
    [new RateLimitedError(), "RATE_LIMITED"],
    [new UnavailableError("config interna"), "UNAVAILABLE"],
    [new DomainError("UNKNOWN", "detalle", 500), "UNKNOWN"],
    [new Error("error crudo del proveedor"), "UNKNOWN"],
    ["string raro", "UNKNOWN"],
  ])("mapea %s al código %s sin exponer el mensaje", (error, code) => {
    const failure = toActionFailure(error);
    expect(failure).toEqual({ ok: false, code });
    expect(JSON.stringify(failure)).not.toContain("detalles internos");
    expect(JSON.stringify(failure)).not.toContain("crudo");
  });
});
