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
import type { Database, Json } from "./database.types";
import { UnavailableError } from "./errors";

// Additive RPCs and read models. Private leases/claims are not app-facing.
type AppDatabase = Database & {
  public: {
    Views: {
      official_analysis_draft: {
        Row: Database["public"]["Tables"]["draft"]["Row"];
        Relationships: [];
      };
    };
    Tables: {
      prospect_analysis: {
        Row: {
          id: string; organization_id: string; prospect_id: string; created_at: string;
          status: string; findings: Json; score: number | null; score_reasons: Json;
          score_version: string; provenance: string; draft_id: string | null; error_code: string | null;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      prospect_analysis_evidence: {
        Row: { organization_id: string; prospect_id: string; analysis_id: string; evidence_id: string };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
    };
    Functions: {
      start_hunter: {
        Args: { p_organization_id: string; p_campaign_id: string; p_idempotency_key: string; p_claim_token: string; p_expires: number; p_mac: string };
        Returns: Json;
      };
      finish_hunter: {
        Args: { p_organization_id: string; p_run_id: string; p_claim_token: string; p_results: string; p_error_code: string | null; p_expires: number; p_mac: string };
        Returns: Database["public"]["Tables"]["run"]["Row"];
      };
      start_prospect_analysis: {
        Args: { p_organization_id: string; p_prospect_id: string; p_idempotency_key: string; p_claim_token: string; p_deadline_ms: number; p_expires: number; p_mac: string };
        Returns: Json;
      };
      finish_prospect_analysis: {
        Args: { p_organization_id: string; p_analysis_id: string; p_claim_token: string; p_payload: string; p_error_code: string | null; p_deadline_ms: number; p_expires: number; p_mac: string };
        Returns: Json;
      };
      review_analysis_draft: {
        Args: { p_organization_id: string; p_draft_id: string; p_decision: string; p_expires: number; p_mac: string };
        Returns: Json;
      };
    };
  };
};

export type DataClient = BackendClient<AppDatabase>;

export interface DataClientConfig {
  /** URL base del backend (p. ej. http://localhost:3001 en local). */
  url: string;
  /** Clave publicable del branch (local: `hpk_v1.local`). No es un secreto. */
  publishableKey: string;
  /** Forzar modo local (loopback). Auto-detectado por defecto. */
  local?: boolean;
  /** `fetch` de transporte personalizado (tests de reconexión/diagnóstico). */
  fetch?: typeof fetch;
  /** Permit scoped consumers to disable the SDK's transient retries. */
  retry?: boolean;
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
  return createClient<AppDatabase>(config.url, config.publishableKey, {
    local: config.local ?? isLoopbackUrl(config.url),
    webTokenProvider: () => token,
    ...(config.retry === undefined ? {} : { db: { retry: config.retry } }),
    ...(config.fetch ? { global: { fetch: config.fetch } } : {}),
  });
}

export function createAnonDataClient(config: DataClientConfig): DataClient {
  return createClient<AppDatabase>(config.url, config.publishableKey, {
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

export type EnvMap = Readonly<Record<string, string | undefined>>;

/** Detecta si el proceso corre en modo AWS (Lambda o configuración explícita). */
export function isAwsRuntime(env: EnvMap = process.env): boolean {
  return env.AMPLIFY_RUNTIME === "aws" || Boolean(env.AWS_LAMBDA_FUNCTION_NAME);
}

/**
 * Resuelve la configuración de Data API (fail-closed en AWS):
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
