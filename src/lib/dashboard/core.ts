/**
 * REG-51 · Núcleo puro del módulo dashboard.
 *
 * Toda la lógica validable sin Next.js vive aquí: decode de claims de sesión,
 * descriptores de cookie segura, parámetros de paginación, saneado de
 * búsqueda, validación estricta de las entradas de las acciones, chequeo de
 * origen, limitador de intentos y el mapeo de errores de dominio a errores
 * públicos (genéricos, allowlist, sin stack traces).
 *
 * Reglas de seguridad (OWASP):
 *  - Entrada: los DTOs de acción aceptan EXACTAMENTE las claves del contrato
 *    (claves extra = ValidationError) y validan UUID/idempotencia/enum antes
 *    de tocar la red.
 *  - Errores: `toActionFailure` es la única superficie que ve el cliente; los
 *    mensajes de acceso son genéricos (IDOR-safe) y jamás incluyen el error
 *    crudo del proveedor de datos.
 *  - Rate limiting: `FixedWindowLimiter` con ventana fija y memoria acotada;
 *    la clave se hashea (no se retiene email/IP en claro más allá de la
 *    petición).
 */

import { createHash } from "node:crypto";
import type { ActionFailure, PublicErrorCode, ProspectStatusFilter, ProspectSignals, ReviewDecision } from "./types";
import { PROSPECT_STATUS_FILTERS, REVIEW_DECISIONS } from "./types";
import {
  DASHBOARD_PAGE_DEFAULT,
  DASHBOARD_PAGE_MAX,
  DASHBOARD_PAGE_SIZE_DEFAULT,
  DASHBOARD_PAGE_SIZE_MAX,
} from "./types";
import { DomainError } from "@/lib/data/errors";
import { ValidationError, validateIdempotencyKey } from "@/lib/domain/validation";

// ---------------------------------------------------------------------------
// Sesión (cookie con el JWT de acceso)
// ---------------------------------------------------------------------------

export const SESSION_COOKIE = "rgw_session";

/** Suelos/techos del TTL de la cookie (segundos), derivados del JWT. */
export const SESSION_MAX_AGE_MIN_S = 60;
export const SESSION_MAX_AGE_MAX_S = 8 * 60 * 60;

export interface SessionClaims {
  userId: string;
  email: string | null;
  name: string | null;
  issuedAt: number;
  expiresAt: number;
}

/**
 * Decodifica (SIN verificar la firma) los claims del JWT de acceso.
 *
 * La ausencia de verificación local es deliberada y segura: el token solo se
 * usa como Bearer contra la Data API, que SÍ lo verifica en cada petición.
 * Un token falsificado, alterado o caducado fracasa en la base y se trata
 * como acceso no válido (mensaje genérico, sin distinguir la causa).
 */
export function decodeSessionClaims(
  token: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): SessionClaims | null {
  if (typeof token !== "string" || token.length === 0 || token.length > 8192) {
    return null;
  }
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => part.length === 0)) {
    return null;
  }
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(Buffer.from(parts[1] as string, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
  const { sub, email, name, exp, iat } = payload;
  if (typeof sub !== "string" || sub.length === 0 || sub.length > 128) return null;
  if (typeof exp !== "number" || !Number.isFinite(exp) || typeof iat !== "number" || !Number.isFinite(iat)) {
    return null;
  }
  if (!Number.isInteger(exp) || !Number.isInteger(iat)) return null;
  if (iat >= exp || exp - iat > SESSION_MAX_AGE_MAX_S) return null;
  if (exp <= nowSeconds) return null; // caducado
  return {
    userId: sub,
    email: typeof email === "string" && email.length <= 320 ? email : null,
    name: typeof name === "string" && name.length <= 300 ? name : null,
    issuedAt: iat,
    expiresAt: exp,
  };
}

export interface SessionCookieSpec {
  name: string;
  value: string;
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: "/";
  maxAge: number;
}

/**
 * Cookie de sesión segura con la FORMA PLANA que exige `cookies().set()` de
 * Next.js (`ResponseCookie`): `HttpOnly` (inaccesible a JS del navegador),
 * `SameSite=Lax` (bloquea envíos cross-site de mutaciones), `Path=/` y
 * `Secure` bajo producción/HTTPS. El TTL se deriva del `exp` real del JWT
 * (acotado).
 *
 * REGRESIÓN (QA REG-51): este descriptor DEBE ser plano. La firma de Next es
 * `set(...args: [key, value, cookie?] | [options: ResponseCookie])`: pasar
 * `{ name, value, options: {...} }` compila, pero Next ignora el objeto
 * anidado y la cookie se escribe SIN HttpOnly/SameSite/Path/Max-Age (el JWT
 * queda legible desde JS y la baja no elimina la cookie). Los tests de
 * serialización real (`ResponseCookies` de Next) lo bloquean.
 */
export function sessionCookieSpec(
  token: string,
  claims: SessionClaims,
  isSecure: boolean,
): SessionCookieSpec {
  const ttl = Math.min(
    Math.max(claims.expiresAt - claims.issuedAt, SESSION_MAX_AGE_MIN_S),
    SESSION_MAX_AGE_MAX_S,
  );
  return {
    name: SESSION_COOKIE,
    value: token,
    httpOnly: true,
    sameSite: "lax",
    secure: isSecure,
    path: "/",
    maxAge: ttl,
  };
}

/**
 * Descriptor para BORRAR la cookie de sesión: MISMO nombre, path y banderas
 * que la de alta, con `maxAge: 0` (Set-Cookie caducado → el navegador la
 * elimina de forma efectiva).
 */
export function clearedSessionCookieSpec(isSecure: boolean): SessionCookieSpec {
  return {
    name: SESSION_COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: isSecure,
    path: "/",
    maxAge: 0,
  };
}

/**
 * Sesión requerida y ausente/caducada. Distinta de "sin permiso": el frontend
 * usa el código `unauthorized` para redirigir a `/acceso` en vez de mostrar
 * un error genérico.
 */
export class SessionRequiredError extends Error {
  constructor() {
    super("la sesión no es válida o ha caducado");
    this.name = "SessionRequiredError";
  }
}

// ---------------------------------------------------------------------------
// Paginación (listas estables)
// ---------------------------------------------------------------------------

export interface ResolvedPage {
  page: number;
  pageSize: number;
  limit: number;
  offset: number;
}

function parseBoundedInt(
  value: number | string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" ? Number.parseInt(value, 10) : NaN;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.trunc(parsed), min), max);
}

/**
 * Resuelve `page`/`pageSize` (acepta strings de searchParams). Los valores
 * inválidos caen en los defaults del contrato; los extremos se acotan para
 * que un `page` gigante no genere offsets absurdos en la base.
 */
export function parsePageParams(query: { page?: number | string; pageSize?: number | string } = {}): ResolvedPage {
  const page = parseBoundedInt(query.page, DASHBOARD_PAGE_DEFAULT, 1, DASHBOARD_PAGE_MAX);
  const pageSize = parseBoundedInt(query.pageSize, DASHBOARD_PAGE_SIZE_DEFAULT, 1, DASHBOARD_PAGE_SIZE_MAX);
  return { page, pageSize, limit: pageSize, offset: (page - 1) * pageSize };
}

export function pageInfo(
  resolved: ResolvedPage,
  total: number,
): { page: number; pageSize: number; total: number; pageCount: number; hasPrev: boolean; hasNext: boolean } {
  const pageCount = Math.max(1, Math.ceil(total / resolved.pageSize));
  return {
    page: resolved.page,
    pageSize: resolved.pageSize,
    total,
    pageCount,
    hasPrev: resolved.page > 1,
    hasNext: resolved.page < pageCount,
  };
}

// ---------------------------------------------------------------------------
// Filtros de lista
// ---------------------------------------------------------------------------

export function parseProspectStatusFilter(value: unknown): ProspectStatusFilter {
  if (typeof value === "string" && (PROSPECT_STATUS_FILTERS as readonly string[]).includes(value)) {
    return value as ProspectStatusFilter;
  }
  return "all";
}

/**
 * Sanea el término de búsqueda antes de construir el filtro `ilike`:
 * conserva solo caracteres útiles para empresa/dominio (incluye acentos) y
 * elimina la sintaxis sensible de PostgREST (comodines `%`/`_`/`*`, comas,
 * paréntesis). Devuelve `undefined` cuando no queda un término válido
 * (no se aplica filtro). Nunca se refleja el término en errores.
 */
export function sanitizeSearchTerm(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 200) return undefined;
  const cleaned = value
    .replace(/[^a-zA-Z0-9áéíóúüñÁÉÍÓÚÜÑ@.\- ]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (cleaned.length < 2 || cleaned.length > 100) return undefined;
  return cleaned;
}

/**
 * Extrae las señales presentes (columna "Señales" del mockup 02) del campo
 * `score_reasons` del prospecto — YA viene en la fila de la lista, sin
 * consultas extra. Defensivo ante contenido corrupto: solo se reconocen las
 * señales oficiales y cualquier forma inválida se trata como ausente.
 */
const KNOWN_SIGNALS: ReadonlySet<string> = new Set(["intent", "fit", "contact"]);

export function parseSignals(scoreReasons: unknown): ProspectSignals {
  const signals: ProspectSignals = { intent: false, fit: false, contact: false };
  if (!Array.isArray(scoreReasons)) return signals;
  for (const reason of scoreReasons) {
    if (typeof reason !== "object" || reason === null) continue;
    const signal = (reason as Record<string, unknown>)["signal"];
    if (typeof signal === "string" && KNOWN_SIGNALS.has(signal)) {
      signals[signal as keyof ProspectSignals] = true;
    }
  }
  return signals;
}

// ---------------------------------------------------------------------------
// Validación estricta de entradas de acciones
// ---------------------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[a-f0-9]{12}$/iu;

function parseUuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID_RE.test(value)) {
    throw new ValidationError(field, `"${field}" debe ser un UUID`);
  }
  return value.toLowerCase();
}

function exactKeys(value: unknown, allowed: readonly string[], label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ValidationError(label, "la entrada debe ser un objeto");
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      throw new ValidationError(key, "campo no permitido en la entrada");
    }
  }
  return record;
}

export interface LoginCoreInput {
  email: string;
  password: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

export function validateLoginInput(input: unknown): LoginCoreInput {
  // `remember` se acepta (boolean opcional) por compatibilidad del contrato
  // con el formulario; el servidor no lo usa para el TTL (ver types.ts).
  const args = exactKeys(input, ["email", "password", "remember"], "login");
  if (args.remember !== undefined && typeof args.remember !== "boolean") {
    throw new ValidationError("remember", "recordar sesión inválido");
  }
  const email = args.email;
  if (typeof email !== "string" || email.length > 320 || !EMAIL_RE.test(email.trim())) {
    throw new ValidationError("email", "email inválido");
  }
  const password = args.password;
  // Nunca se registra ni se refleja la contraseña en mensajes.
  if (typeof password !== "string" || password.length === 0 || password.length > 200) {
    throw new ValidationError("password", "contraseña inválida");
  }
  return { email: email.trim().toLowerCase(), password };
}

export interface RunProspectSearchCoreInput {
  campaignId: string;
  idempotencyKey: string;
}

export function validateRunProspectSearchInput(input: unknown): RunProspectSearchCoreInput {
  const args = exactKeys(input, ["campaignId", "idempotencyKey"], "runProspectSearch");
  const campaignId = parseUuid(args.campaignId, "campaignId");
  const idempotencyKey = validateIdempotencyKey(args.idempotencyKey);
  return { campaignId, idempotencyKey };
}

export interface AnalyzeProspectCoreInput {
  prospectId: string;
  idempotencyKey: string;
}

export function validateAnalyzeProspectInput(input: unknown): AnalyzeProspectCoreInput {
  const args = exactKeys(input, ["prospectId", "idempotencyKey"], "analyzeProspect");
  const prospectId = parseUuid(args.prospectId, "prospectId");
  const idempotencyKey = validateIdempotencyKey(args.idempotencyKey);
  return { prospectId, idempotencyKey };
}

export interface ReviewDraftCoreInput {
  draftId: string;
  decision: ReviewDecision;
}

export function validateReviewDraftInput(input: unknown): ReviewDraftCoreInput {
  const args = exactKeys(input, ["draftId", "decision"], "reviewDraft");
  const draftId = parseUuid(args.draftId, "draftId");
  const decision = args.decision;
  if (typeof decision !== "string" || !(REVIEW_DECISIONS as readonly string[]).includes(decision)) {
    throw new ValidationError("decision", "decisión de revisión inválida");
  }
  return { draftId, decision: decision as ReviewDecision };
}

// ---------------------------------------------------------------------------
// Origen de las mutaciones (defensa en profundidad sobre Next.js)
// ---------------------------------------------------------------------------

/**
 * Comprueba que el `Origin` de la petición (si el navegador lo envía)
 * coincide con el host atendido. Next.js ya rechaza acciones con origen
 * cruzado; esto añade una verificación explícita y testeable. Sin `Origin`
 * no se rechaza (compatibilidad); la protección base de Next permanece.
 */
export function sameOrigin(origin: string | null, host: string | null): boolean {
  if (origin === null) return true;
  if (host === null) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** Host atendido: `x-forwarded-host` si hay proxy, si no `host`. */
export function requestHost(forwardedHost: string | null, host: string | null): string | null {
  const first = forwardedHost?.split(",")[0]?.trim();
  if (first && /^[A-Za-z0-9.\-:_]+$/u.test(first) && first.length <= 255) return first;
  if (host && host.length <= 255) return host;
  return null;
}

// ---------------------------------------------------------------------------
// Rate limiting (ventana fija, memoria por proceso)
// ---------------------------------------------------------------------------

export interface LimiterClock {
  now(): number;
}

export const SYSTEM_CLOCK: LimiterClock = { now: () => Date.now() };

export interface AttemptResult {
  allowed: boolean;
  retryAfterMs: number;
}

/** Limitador por proceso: suficiente para el MVP de una sola instancia. */
export class FixedWindowLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  constructor(
    readonly max: number,
    readonly windowMs: number,
    private readonly clock: LimiterClock = SYSTEM_CLOCK,
  ) {}

  attempt(key: string): AttemptResult {
    const now = this.clock.now();
    this.prune(now);
    const bucket = this.buckets.get(key);
    if (bucket === undefined || now >= bucket.resetAt) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return { allowed: true, retryAfterMs: 0 };
    }
    if (bucket.count >= this.max) {
      return { allowed: false, retryAfterMs: bucket.resetAt - now };
    }
    bucket.count += 1;
    return { allowed: true, retryAfterMs: 0 };
  }

  /** Libera la clave (p. ej. tras un login correcto) sin afectar a otras. */
  reset(key: string): void {
    this.buckets.delete(key);
  }

  /** Poda perezosa: la memoria queda acotada aunque ataquen con claves nuevas. */
  private prune(now: number): void {
    if (this.buckets.size < 256) return;
    for (const [key, bucket] of this.buckets) {
      if (now >= bucket.resetAt) this.buckets.delete(key);
    }
  }
}

export const LOGIN_MAX_ATTEMPTS = 10;
export const LOGIN_WINDOW_MS = 5 * 60_000;

/**
 * Clave de rate limiting de login: IP (de `x-forwarded-for`) + email,
 * HASHEADA con SHA-256 para no retener PII en claro dentro del limitador.
 * Un atacante solo bloquea su propia combinación IP+email, no a la víctima.
 */
export function loginAttemptKey(forwardedFor: string | null, email: string): string {
  const first = forwardedForFirst(forwardedFor);
  return createHash("sha256").update(`${first}|${email.trim().toLowerCase()}`).digest("hex");
}

function forwardedForFirst(forwardedFor: string | null): string {
  const candidate = forwardedFor?.split(",")[0]?.trim() ?? "";
  return /^[a-fA-F0-9.:]{1,45}$/u.test(candidate) ? candidate.toLowerCase() : "local";
}

// ---------------------------------------------------------------------------
// Mapeo de errores → fallo público (allowlist de códigos)
// ---------------------------------------------------------------------------

/**
 * Única traducción de errores hacia el cliente. El servidor devuelve SOLO un
 * código de la allowlist (mayúsculas, alineado con la tabla de copys del
 * frontend): ningún mensaje, stack ni detalle del proveedor de datos cruza
 * la frontera. Los accesos son genéricos por diseño (IDOR-safe).
 */
export function toActionFailure(error: unknown): ActionFailure {
  if (error instanceof SessionRequiredError) {
    return { ok: false, code: "UNAUTHORIZED" };
  }
  if (error instanceof ValidationError) {
    return { ok: false, code: "VALIDATION" };
  }
  if (error instanceof DomainError) {
    const code: PublicErrorCode =
      error.code === "FORBIDDEN"
        ? "FORBIDDEN"
        : error.code === "NOT_FOUND"
          ? "NOT_FOUND"
          : error.code === "CONFLICT"
            ? "CONFLICT"
            : error.code === "RATE_LIMITED"
              ? "RATE_LIMITED"
              : error.code === "VALIDATION"
                ? "VALIDATION"
                : error.code === "UNAVAILABLE"
                  ? "UNAVAILABLE"
                  : "UNKNOWN";
    return { ok: false, code };
  }
  return { ok: false, code: "UNKNOWN" };
}
