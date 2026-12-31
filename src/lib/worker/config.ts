/**
 * REG-52 · Configuración de ejecución y límites del worker (local vs AWS).
 *
 * Fail-closed en AWS: cuando se ejecuta en Lambda o con `AMPLIFY_RUNTIME=aws`
 * exige `AMPLIFY_BACKEND_URL` HTTPS no loopback y una clave publicable real
 * (nunca `hpk_v1.local`). El scheduler permanece apagado por defecto.
 */

import {
  isAwsRuntime,
  resolveRuntimeDataConfig,
  type EnvMap,
} from "@/lib/data/client";
import { UnavailableError } from "@/lib/data/errors";
import {
  WORKER_DEADLINE_DEFAULT_MS,
  WORKER_DEADLINE_MAX_MS,
  WORKER_DEADLINE_MIN_MS,
  WORKER_MAX_ANALYSES_DEFAULT,
  WORKER_MAX_ANALYSES_MAX,
  WORKER_MAX_ANALYSES_MIN,
} from "./types";

export { isAwsRuntime, resolveRuntimeDataConfig, type EnvMap };

function parseStrictInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  label: string,
): number {
  const value = raw ?? String(fallback);
  if (!/^[0-9]{1,7}$/u.test(value)) {
    throw new UnavailableError(`${label} no configurado correctamente`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new UnavailableError(`${label} fuera de rango permitido`);
  }
  return parsed;
}

/** Plazo global síncrono del worker (1000..110000 ms, por defecto 60000 ms). */
export function resolveWorkerDeadlineMs(env: EnvMap = process.env): number {
  return parseStrictInt(
    env.WORKER_DEADLINE_MS,
    WORKER_DEADLINE_DEFAULT_MS,
    WORKER_DEADLINE_MIN_MS,
    WORKER_DEADLINE_MAX_MS,
    "WORKER_DEADLINE_MS",
  );
}

/** Tope de análisis por invocación del worker (1..20, por defecto 20). */
export function resolveWorkerMaxAnalyses(env: EnvMap = process.env): number {
  return parseStrictInt(
    env.WORKER_MAX_ANALYSES,
    WORKER_MAX_ANALYSES_DEFAULT,
    WORKER_MAX_ANALYSES_MIN,
    WORKER_MAX_ANALYSES_MAX,
    "WORKER_MAX_ANALYSES",
  );
}

/**
 * El scheduler (EventBridge) está APAGADO por defecto. Solo la cadena exacta
 * `"true"` habilita el interruptor; cualquier otro valor o ausencia es false.
 */
export function isSchedulerEnabled(env: EnvMap = process.env): boolean {
  return env.SCHEDULER_ENABLED === "true";
}
