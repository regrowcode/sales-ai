/**
 * REG-52 (S6) · Adaptador de entrada Lambda + definición EventBridge Scheduler.
 *
 * Política de seguridad y activación (ADR 0001 + Linear REG-52):
 *  - EventBridge Scheduler nace APAGADO (`state: "DISABLED"` y
 *    `SCHEDULER_ENABLED=false` por defecto).
 *  - Ninguna invocación programada se ejecuta sin habilitación explícita Y
 *    una identidad de ejecución aprobada (nunca `service_role` implícito ni
 *    tokens de usuario persistidos en el evento).
 *  - Las respuestas de error exponen únicamente códigos de una allowlist.
 */

import type { SessionInfo } from "@/lib/auth/session";
import type { DataClientConfig } from "@/lib/data/client";
import { DomainError } from "@/lib/data/errors";
import { ValidationError, validateIdempotencyKey } from "@/lib/domain/validation";
import { isSchedulerEnabled, resolveRuntimeDataConfig, type EnvMap } from "./config";
import { createWorkerLogger, type WorkerLogger } from "./logger";
import { runCampaignWorker, type WorkerDependencies } from "./run-campaign-worker";
import {
  WORKER_MAX_ANALYSES_MAX,
  WORKER_MAX_ANALYSES_MIN,
  type WorkerErrorCode,
  type WorkerLambdaEvent,
  type WorkerLambdaResponse,
  type WorkerResult,
} from "./types";

const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const SCHEDULE_WINDOW_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u;

/**
 * Definición declarativa del EventBridge Scheduler para AWS.
 * Permanece `DISABLED` hasta autorización explícita del fundador + identidad
 * de ejecución aprobada (ADR 0001).
 */
export const DEFAULT_EVENTBRIDGE_SCHEDULE = {
  name: "regrowcode-sales-ai-daily-worker",
  state: "DISABLED" as const,
  scheduleExpression: "cron(0 7 * * ? *)",
  scheduleExpressionTimezone: "Europe/Madrid",
  flexibleTimeWindow: { mode: "OFF" as const },
  retryPolicy: { maximumRetryAttempts: 0, maximumEventAgeInSeconds: 60 },
  maxConcurrency: 1,
} as const;

export function parseLambdaEvent(event: unknown): WorkerLambdaEvent {
  if (typeof event !== "object" || event === null || Array.isArray(event)) {
    throw new ValidationError("event", "el evento Lambda debe ser un objeto");
  }
  const record = event as Record<string, unknown>;
  const trigger = record.trigger;
  if (trigger !== "manual" && trigger !== "scheduled") {
    throw new ValidationError("trigger", "trigger debe ser manual o scheduled");
  }

  const allowed =
    trigger === "manual"
      ? new Set(["trigger", "campaignId", "idempotencyKey", "maxAnalyses"])
      : new Set(["trigger", "campaignId", "scheduleWindow", "maxAnalyses"]);

  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      throw new ValidationError(key, "campo no permitido en el evento Lambda");
    }
  }

  const campaignId = record.campaignId;
  if (typeof campaignId !== "string" || !UUID_RE.test(campaignId)) {
    throw new ValidationError("campaignId", "campaignId debe ser un UUID válido");
  }

  const maxAnalyses = record.maxAnalyses;
  if (maxAnalyses !== undefined) {
    if (
      typeof maxAnalyses !== "number" ||
      !Number.isInteger(maxAnalyses) ||
      maxAnalyses < WORKER_MAX_ANALYSES_MIN ||
      maxAnalyses > WORKER_MAX_ANALYSES_MAX
    ) {
      throw new ValidationError("maxAnalyses", "maxAnalyses fuera de rango");
    }
  }

  if (trigger === "manual") {
    const idempotencyKey = validateIdempotencyKey(record.idempotencyKey);
    return {
      trigger: "manual",
      campaignId: campaignId.toLowerCase(),
      idempotencyKey,
      ...(maxAnalyses !== undefined ? { maxAnalyses } : {}),
    };
  }

  const scheduleWindow = record.scheduleWindow;
  if (typeof scheduleWindow !== "string" || !SCHEDULE_WINDOW_RE.test(scheduleWindow)) {
    throw new ValidationError("scheduleWindow", "scheduleWindow debe ser YYYY-MM-DD");
  }
  return {
    trigger: "scheduled",
    campaignId: campaignId.toLowerCase(),
    scheduleWindow,
    ...(maxAnalyses !== undefined ? { maxAnalyses } : {}),
  };
}

function mapErrorResponse(error: unknown): { statusCode: number; errorCode: WorkerErrorCode } {
  if (error instanceof ValidationError) {
    return { statusCode: 400, errorCode: "VALIDATION" };
  }
  if (error instanceof DomainError) {
    switch (error.code) {
      case "VALIDATION":
        return { statusCode: 400, errorCode: "VALIDATION" };
      case "FORBIDDEN":
        return { statusCode: 403, errorCode: "FORBIDDEN" };
      case "NOT_FOUND":
        return { statusCode: 404, errorCode: "NOT_FOUND" };
      case "CONFLICT":
        return { statusCode: 409, errorCode: "CONFLICT" };
      case "RATE_LIMITED":
        return { statusCode: 429, errorCode: "RATE_LIMITED" };
      case "UNAVAILABLE":
        return { statusCode: 503, errorCode: "UNAVAILABLE" };
      default:
        return { statusCode: 500, errorCode: "UNKNOWN" };
    }
  }
  return { statusCode: 500, errorCode: "UNKNOWN" };
}

export interface WorkerLambdaDeps {
  env?: EnvMap;
  logger?: WorkerLogger;
  config?: DataClientConfig;
  /**
   * Identidad verificada en servidor para la invocación actual (nunca llega
   * dentro del evento JSON). Para `scheduled`, permanece indefinida hasta que
   * el fundador apruebe una identidad restringida o rol privilegiado por escrito.
   */
  resolveSession?: (event: WorkerLambdaEvent) => Promise<SessionInfo | null>;
  executeWorker?: (
    session: SessionInfo,
    config: DataClientConfig,
    input: { campaignId: string; idempotencyKey: string; maxAnalyses?: number },
    deps?: WorkerDependencies,
  ) => Promise<WorkerResult>;
  workerDeps?: WorkerDependencies;
}

export function createWorkerLambdaHandler(deps: WorkerLambdaDeps = {}) {
  const env = deps.env ?? process.env;
  const logger = deps.logger ?? createWorkerLogger();
  const execute = deps.executeWorker ?? runCampaignWorker;

  return async function handleWorkerEvent(rawEvent: unknown): Promise<WorkerLambdaResponse> {
    let parsed: WorkerLambdaEvent;
    try {
      parsed = parseLambdaEvent(rawEvent);
    } catch (error) {
      const mapped = mapErrorResponse(error);
      logger.log("warn", {
        event: "worker.rejected",
        stage: "lambda",
        errorCode: mapped.errorCode,
      });
      return { ok: false, ...mapped };
    }

    if (parsed.trigger === "scheduled" && !isSchedulerEnabled(env)) {
      logger.log("warn", {
        event: "worker.rejected",
        stage: "lambda",
        trigger: "scheduled",
        campaignId: parsed.campaignId,
        errorCode: "SCHEDULER_DISABLED",
      });
      return { ok: false, statusCode: 403, errorCode: "SCHEDULER_DISABLED" };
    }

    let config: DataClientConfig;
    try {
      config = deps.config ?? resolveRuntimeDataConfig(env);
    } catch (error) {
      const mapped = mapErrorResponse(error);
      logger.log("error", {
        event: "worker.rejected",
        stage: "config",
        trigger: parsed.trigger,
        campaignId: parsed.campaignId,
        errorCode: mapped.errorCode,
      });
      return { ok: false, ...mapped };
    }

    const session = deps.resolveSession ? await deps.resolveSession(parsed) : null;
    if (session === null) {
      const errorCode: WorkerErrorCode =
        parsed.trigger === "scheduled" ? "EXECUTION_IDENTITY_UNAVAILABLE" : "UNAUTHORIZED";
      const statusCode = parsed.trigger === "scheduled" ? 403 : 401;
      logger.log("warn", {
        event: "worker.rejected",
        stage: "auth",
        trigger: parsed.trigger,
        campaignId: parsed.campaignId,
        errorCode,
      });
      return { ok: false, statusCode, errorCode };
    }

    const idempotencyKey =
      parsed.trigger === "manual"
        ? parsed.idempotencyKey
        : `sched-${parsed.scheduleWindow}`;

    try {
      const result = await execute(
        session,
        config,
        {
          campaignId: parsed.campaignId,
          idempotencyKey,
          ...(parsed.maxAnalyses !== undefined ? { maxAnalyses: parsed.maxAnalyses } : {}),
        },
        { env, logger, ...deps.workerDeps },
      );
      return { ok: true, statusCode: 200, result };
    } catch (error) {
      const mapped = mapErrorResponse(error);
      logger.log("error", {
        event: "worker.lambda_failed",
        stage: "lambda",
        trigger: parsed.trigger,
        campaignId: parsed.campaignId,
        errorCode: mapped.errorCode,
      });
      return { ok: false, ...mapped };
    }
  };
}
