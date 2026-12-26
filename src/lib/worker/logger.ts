/**
 * REG-52 · Logger JSON estructurado sin PII ni secretos.
 *
 * Política allowlist estricta: solo se serializan campos escalares técnicos
 * aprobados (IDs opacos, conteos, estados, duraciones y códigos de error).
 * Cualquier clave fuera de la lista (email, nombre, cuerpo de borrador, citas,
 * URLs, tokens, contraseñas o headers) se descarta antes de emitir la línea.
 */

export type WorkerLogLevel = "info" | "warn" | "error";

export interface WorkerLogRecord {
  event: string;
  stage?: string;
  trigger?: string;
  organizationId?: string;
  campaignId?: string;
  runId?: string;
  prospectId?: string;
  analysisId?: string;
  draftId?: string;
  status?: string;
  runStatus?: string;
  errorCode?: string | null;
  durationMs?: number;
  remainingMs?: number;
  totalFound?: number;
  totalTargeted?: number;
  totalAnalyzed?: number;
  totalScored?: number;
  totalDrafts?: number;
  totalFailed?: number;
  totalSkipped?: number;
  costEstimate?: number;
  score?: number | null;
  maxAnalyses?: number;
  deadlineMs?: number;
}

const ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "event",
  "stage",
  "trigger",
  "organizationId",
  "campaignId",
  "runId",
  "prospectId",
  "analysisId",
  "draftId",
  "status",
  "runStatus",
  "errorCode",
  "durationMs",
  "remainingMs",
  "totalFound",
  "totalTargeted",
  "totalAnalyzed",
  "totalScored",
  "totalDrafts",
  "totalFailed",
  "totalSkipped",
  "costEstimate",
  "score",
  "maxAnalyses",
  "deadlineMs",
]);

const MAX_STRING_LEN = 120;

/**
 * Defensa en profundidad: aunque solo pasan claves permitidas, cualquier valor
 * que parezca correo, JWT, Bearer, URL o clave hexadecimal larga se redacta.
 */
const SENSITIVE_VALUE_RE =
  /(@|bearer\s+|eyJ[A-Za-z0-9_-]{8,}\.|https?:\/\/|\b[0-9a-f]{64}\b|hpk_|sk-)/iu;

function sanitizeScalar(value: unknown): string | number | null | undefined {
  if (value === null || value === undefined) return value;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "string") {
    const trimmed = value.replace(/[\r\n\t]+/gu, " ").trim().slice(0, MAX_STRING_LEN);
    if (SENSITIVE_VALUE_RE.test(trimmed)) return "[REDACTED]";
    return trimmed;
  }
  return undefined;
}

export interface WorkerLogger {
  log(level: WorkerLogLevel, record: WorkerLogRecord & Record<string, unknown>): void;
}

export interface WorkerLoggerOptions {
  sink?: (line: string) => void;
  now?: () => string;
}

export function sanitizeWorkerLog(
  level: WorkerLogLevel,
  input: Record<string, unknown>,
  timestamp: string,
): Record<string, string | number | null> {
  const out: Record<string, string | number | null> = {
    ts: timestamp,
    level,
    service: "regrowcode-sales-ai-worker",
  };
  for (const [key, raw] of Object.entries(input)) {
    if (!ALLOWED_KEYS.has(key)) continue;
    const clean = sanitizeScalar(raw);
    if (clean !== undefined) out[key] = clean;
  }
  return out;
}

export function createWorkerLogger(options: WorkerLoggerOptions = {}): WorkerLogger {
  const sink = options.sink ?? ((line: string) => { process.stdout.write(`${line}\n`); });
  const now = options.now ?? (() => new Date().toISOString());

  return {
    log(level, record) {
      const sanitized = sanitizeWorkerLog(level, record, now());
      sink(JSON.stringify(sanitized));
    },
  };
}
