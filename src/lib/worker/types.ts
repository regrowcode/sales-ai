/**
 * REG-52 (S6) · Contratos y límites del worker integrado.
 *
 * El worker orquesta de forma síncrona Hunter → Research/Scoring → Draft
 * reutilizando los módulos aprobados REG-49 y REG-50 (fixtures únicamente;
 * sin fuentes externas, sin IA real ni envío automático).
 */

import type { AnalysisResult } from "@/lib/analysis/rules";
import type { RunStatus } from "@/lib/domain/types";

/** Plazo global del worker (ms): siempre por debajo del timeout Lambda (120 s). */
export const WORKER_DEADLINE_DEFAULT_MS = 60_000;
export const WORKER_DEADLINE_MIN_MS = 1_000;
export const WORKER_DEADLINE_MAX_MS = 110_000;

/** Margen mínimo (ms) necesario antes de iniciar el análisis de otro prospecto. */
export const WORKER_MIN_REMAINING_MS = 250;

/** Tope de análisis por ejecución del worker (alineado con cuotas REG-49/50). */
export const WORKER_MAX_ANALYSES_DEFAULT = 20;
export const WORKER_MAX_ANALYSES_MIN = 1;
export const WORKER_MAX_ANALYSES_MAX = 20;

/** Tope de filas de evidencia leídas para resolver prospectos de un run Hunter. */
export const WORKER_EVIDENCE_SCAN_LIMIT = 200;

export type WorkerStatus = "completed" | "partial" | "failed";

export interface WorkerInput {
  campaignId: string;
  idempotencyKey: string;
  maxAnalyses?: number;
}

export interface ValidatedWorkerInput {
  campaignId: string;
  idempotencyKey: string;
  maxAnalyses?: number;
}

export interface WorkerProspectOutcome {
  prospectId: string;
  analysisId: string | null;
  status: AnalysisResult["status"] | "skipped" | "error";
  score: number | null;
  draftId: string | null;
  errorCode: string | null;
}

export interface WorkerResult {
  status: WorkerStatus;
  organizationId: string;
  campaignId: string;
  runId: string;
  runStatus: RunStatus;
  idempotencyKey: string;
  totalFound: number;
  totalTargeted: number;
  totalAnalyzed: number;
  totalScored: number;
  totalDrafts: number;
  totalFailed: number;
  totalSkipped: number;
  costEstimate: number;
  durationMs: number;
  errorCode: string | null;
  outcomes: WorkerProspectOutcome[];
}

export type WorkerTrigger = "manual" | "scheduled";

export interface ManualWorkerEvent {
  trigger: "manual";
  campaignId: string;
  idempotencyKey: string;
  maxAnalyses?: number;
}

export interface ScheduledWorkerEvent {
  trigger: "scheduled";
  campaignId: string;
  /** Ventana lógica UTC (YYYY-MM-DD) usada para derivar clave idempotente. */
  scheduleWindow: string;
  maxAnalyses?: number;
}

export type WorkerLambdaEvent = ManualWorkerEvent | ScheduledWorkerEvent;

export type WorkerErrorCode =
  | "VALIDATION"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "UNAVAILABLE"
  | "SCHEDULER_DISABLED"
  | "EXECUTION_IDENTITY_UNAVAILABLE"
  | "UNKNOWN";

export type WorkerLambdaResponse =
  | { ok: true; statusCode: 200; result: WorkerResult }
  | { ok: false; statusCode: number; errorCode: WorkerErrorCode };
