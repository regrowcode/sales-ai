/**
 * REG-52 · Configuración de ejecución y límites del worker (local vs AWS).
 *
 * Fail-closed en AWS: cuando se ejecuta en Lambda o con `AMPLIFY_RUNTIME=aws`
 * exige `AMPLIFY_BACKEND_URL` HTTPS no loopback y una clave publicable real
 * (nunca `hpk_v1.local`). El scheduler permanece apagado por defecto.
 */

import { isLoopbackUrl, localConfig, type DataClientConfig } from "@/lib/data/client";
import { UnavailableError } from "@/lib/data/errors";
import {
  WORKER_DEADLINE_DEFAULT_MS,
  WORKER_DEADLINE_MAX_MS,
  WORKER_DEADLINE_MIN_MS,
  WORKER_MAX_ANALYSES_DEFAULT,
  WORKER_MAX_ANALYSES_MAX,
  WORKER_MAX_ANALYSES_MIN,
} from "./types";

export type EnvMap = Readonly<Record<string, string | undefined>>;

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

/** Detecta si el proceso corre en modo AWS (Lambda o configuración explícita). */
export function isAwsRuntime(env: EnvMap = process.env): boolean {
  return env.AMPLIFY_RUNTIME === "aws" || Boolean(env.AWS_LAMBDA_FUNCTION_NAME);
}

/**
 * Resuelve la configuración de Data API:
 * - En AWS (`AMPLIFY_RUNTIME=aws` o Lambda): exige URL HTTPS no loopback y
 *   clave publicable explícita (nunca `hpk_v1.local`). Falla cerrado si falta.
 * - En local: permite el stack local por defecto (loopback).
 */
export function resolveRuntimeDataConfig(env: EnvMap = process.env): DataClientConfig {
  const url = env.AMPLIFY_BACKEND_URL?.trim();
  const publishableKey = env.AMPLIFY_BACKEND_PUBLISHABLE_KEY?.trim();

  if (isAwsRuntime(env)) {
    if (!url || !publishableKey) {
      throw new UnavailableError("configuración AWS del backend incompleta");
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new UnavailableError("AMPLIFY_BACKEND_URL inválida");
    }
    if (parsed.protocol !== "https:" || isLoopbackUrl(url)) {
      throw new UnavailableError("AMPLIFY_BACKEND_URL debe ser HTTPS y no loopback en AWS");
    }
    if (publishableKey === "hpk_v1.local" || publishableKey.length < 8) {
      throw new UnavailableError("AMPLIFY_BACKEND_PUBLISHABLE_KEY inválida para AWS");
    }
    return { url, publishableKey, local: false };
  }

  return localConfig({
    ...(url ? { url } : {}),
    ...(publishableKey ? { publishableKey } : {}),
    local: url ? isLoopbackUrl(url) : true,
  });
}
