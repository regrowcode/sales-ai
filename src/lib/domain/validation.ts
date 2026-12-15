/**
 * Validación de entradas de dominio.
 *
 * Reglas de seguridad (OWASP): toda entrada que llega al modelo se valida y
 * acota (longitudes, formato y rangos). La organización NO se valida aquí:
 * se deriva de la sesión verificada y la membresía (ver auth/session.ts), y
 * nunca se acepta como entrada del cliente.
 */

export class ValidationError extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = "ValidationError";
    this.field = field;
  }
}

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

export function validateIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(value)) {
    throw new ValidationError(
      "idempotencyKey",
      "la clave de idempotencia debe tener entre 1 y 200 caracteres [A-Za-z0-9._-] y empezar por alfanumérico",
    );
  }
  return value;
}

function requireText(
  field: string,
  value: unknown,
  min: number,
  max: number,
): string {
  if (typeof value !== "string") {
    throw new ValidationError(field, `"${field}" debe ser texto`);
  }
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw new ValidationError(
      field,
      `"${field}" debe tener entre ${min} y ${max} caracteres`,
    );
  }
  return trimmed;
}

export interface CampaignInput {
  name: string;
  sector: string;
  market: string;
  query: string;
  maxResults: number;
  enabled: boolean;
}

export function validateCampaignInput(input: unknown): CampaignInput {
  if (typeof input !== "object" || input === null) {
    throw new ValidationError("campaign", "la campaña debe ser un objeto");
  }
  const i = input as Record<string, unknown>;
  const maxResults = i.maxResults;
  if (
    typeof maxResults !== "number" ||
    !Number.isInteger(maxResults) ||
    maxResults < 1 ||
    maxResults > 1000
  ) {
    throw new ValidationError(
      "maxResults",
      "maxResults debe ser un entero entre 1 y 1000",
    );
  }
  return {
    name: requireText("name", i.name, 1, 200),
    sector: requireText("sector", i.sector, 1, 200),
    market: requireText("market", i.market, 1, 200),
    query: requireText("query", i.query, 1, 2000),
    maxResults,
    enabled: i.enabled === true,
  };
}

/**
 * Normaliza un dominio para deduplicación: minúsculas, sin esquema, sin
 * usuario, sin ruta, sin query y sin fragmento. No resuelve DNS (solo forma).
 */
export function normalizeDomain(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (raw.length === 0) {
    throw new ValidationError("domain", "el dominio no puede estar vacío");
  }
  let candidate = raw;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) {
    candidate = `http://${candidate}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new ValidationError("domain", `dominio inválido: "${raw}"`);
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host.length === 0 ||
    host.length > 512 ||
    !host.includes(".") ||
    host.includes("..")
  ) {
    throw new ValidationError("domain", `dominio inválido: "${raw}"`);
  }
  return host;
}

export interface ProspectInput {
  normalizedDomain: string;
  name: string;
  website?: string | null;
  score?: number | null;
  scoreReasons?: unknown[] | null;
  status?: string;
  campaignId?: string | null;
}

export function validateProspectInput(input: unknown): ProspectInput {
  if (typeof input !== "object" || input === null) {
    throw new ValidationError("prospect", "el prospecto debe ser un objeto");
  }
  const i = input as Record<string, unknown>;

  const score = i.score;
  if (score !== undefined && score !== null) {
    if (
      typeof score !== "number" ||
      !Number.isInteger(score) ||
      score < 0 ||
      score > 100
    ) {
      throw new ValidationError("score", "score debe ser un entero entre 0 y 100");
    }
  }

  const website = i.website;
  if (website !== undefined && website !== null) {
    if (typeof website !== "string" || website.length > 2048) {
      throw new ValidationError("website", "website debe ser texto de ≤ 2048 caracteres");
    }
  }

  const status = i.status ?? "new";
  if (
    typeof status !== "string" ||
    !["new", "scored", "pending_review", "dismissed"].includes(status)
  ) {
    throw new ValidationError("status", `estado de prospecto inválido: "${String(status)}"`);
  }

  const scoreReasons = i.scoreReasons ?? null;
  if (scoreReasons !== null) {
    if (!Array.isArray(scoreReasons) || scoreReasons.length > 50) {
      throw new ValidationError("scoreReasons", "scoreReasons debe ser una lista de ≤ 50 elementos");
    }
  }

  return {
    normalizedDomain: normalizeDomain(i.normalizedDomain),
    name: requireText("name", i.name, 1, 300),
    website: (website as string | null | undefined) ?? null,
    score: (score as number | null | undefined) ?? null,
    scoreReasons: scoreReasons as unknown[] | null,
    status,
    campaignId: (i.campaignId as string | null | undefined) ?? null,
  };
}

/** Límite explícito de vínculos evidencia↔borrador (alineado con la RPC). */
export const MAX_DRAFT_EVIDENCE_LINKS = 50;

/**
 * Valida la lista de IDs de evidencia para un borrador: lista acotada de UUIDs.
 */
export function validateEvidenceIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new ValidationError("evidenceIds", "evidenceIds debe ser una lista");
  }
  if (value.length > MAX_DRAFT_EVIDENCE_LINKS) {
    throw new ValidationError(
      "evidenceIds",
      `evidenceIds debe tener como máximo ${MAX_DRAFT_EVIDENCE_LINKS} elementos`,
    );
  }
  const result: string[] = [];
  for (const id of value) {
    if (typeof id !== "string" || id.length === 0 || id.length > 64) {
      throw new ValidationError("evidenceIds", "evidenceIds contiene un id inválido");
    }
    result.push(id);
  }
  return result;
}
