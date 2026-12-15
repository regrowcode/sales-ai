/**
 * Claves de idempotencia para ejecuciones (run).
 *
 * Una clave identifica de forma estable una ejecución lógica por organización:
 * repetir la misma clave devuelve la ejecución existente en lugar de crear un
 * duplicado (la base lo garantiza con UNIQUE (organization_id, idempotency_key)
 * y la RPC `create_run`).
 */

import { randomUUID } from "node:crypto";

const MAX_KEY_LENGTH = 200;

/**
 * Genera una clave de idempotencia apta para la restricción de la BD
 * (`^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$`).
 */
export function generateIdempotencyKey(prefix?: string): string {
  const uuid = randomUUID();
  const base = prefix ? `${sanitize(prefix)}-${uuid}` : uuid;
  return base.slice(0, MAX_KEY_LENGTH);
}

/**
 * Deriva una clave determinista (para fixtures/seed y para que una misma
 * entrada reproduzca la misma clave). Útil en tests que repiten el flujo.
 */
export function deterministicIdempotencyKey(seed: string): string {
  const slug = sanitize(seed) || "run";
  return `${slug}`.slice(0, MAX_KEY_LENGTH);
}

function sanitize(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 160);
  if (cleaned.length === 0) return "";
  return /^[A-Za-z0-9]/.test(cleaned) ? cleaned : `k-${cleaned}`;
}
