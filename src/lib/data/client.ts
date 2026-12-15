/**
 * Cliente de datos tipado (PostgREST / Data API de Amplify Gen 3).
 *
 * Dos variantes, ambas contra la Data API y sujetas a RLS:
 *  - `createUserDataClient`: identidad del usuario vía JWT Bearer (rol
 *    `authenticated`). Es el único camino para operaciones de aplicación.
 *  - `createAnonDataClient`: solo apikey (rol `anon`); no lee datos privados.
 *
 * Nunca se construye aquí un cliente service_role (SigV4): esa vía queda
 * reservada a migraciones/seed/admin y no forma parte de la aplicación.
 */

import { createClient, type BackendClient } from "@aws-amplifygen3/backend-client-js";
import type { Database } from "./database.types";

export type DataClient = BackendClient<Database>;

export interface DataClientConfig {
  /** URL base del backend (p. ej. http://localhost:3001 en local). */
  url: string;
  /** Clave publicable del branch (local: `hpk_v1.local`). No es un secreto. */
  publishableKey: string;
  /** Forzar modo local (loopback). Auto-detectado por defecto. */
  local?: boolean;
  /** `fetch` de transporte personalizado (tests de reconexión/diagnóstico). */
  fetch?: typeof fetch;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);

export function isLoopbackUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return (
      LOOPBACK_HOSTS.has(host) ||
      host.endsWith(".localhost") ||
      /^127\.\d+\.\d+\.\d+$/.test(host)
    );
  } catch {
    return false;
  }
}

export function createUserDataClient(
  config: DataClientConfig,
  token: string,
): DataClient {
  return createClient<Database>(config.url, config.publishableKey, {
    local: config.local ?? isLoopbackUrl(config.url),
    webTokenProvider: () => token,
    ...(config.fetch ? { global: { fetch: config.fetch } } : {}),
  });
}

export function createAnonDataClient(config: DataClientConfig): DataClient {
  return createClient<Database>(config.url, config.publishableKey, {
    local: config.local ?? isLoopbackUrl(config.url),
    ...(config.fetch ? { global: { fetch: config.fetch } } : {}),
  });
}

/** Configuración por defecto para el stack local (`aws amplifygen3 local run`). */
export function localConfig(
  overrides: Partial<DataClientConfig> = {},
): DataClientConfig {
  return {
    url: process.env.AMPLIFY_BACKEND_URL ?? "http://localhost:3001",
    publishableKey:
      process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY ?? "hpk_v1.local",
    local: true,
    ...overrides,
  };
}
