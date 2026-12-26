/**
 * REG-52 (S6) · Worker modular integrado (Hunter → Research/Scoring → Draft).
 *
 * Orquesta en una única invocación síncrona de servidor:
 *  1. Resolución de organización desde la sesión verificada (JWT + RLS).
 *  2. Búsqueda Hunter (REG-49, fixtures, cuota y concurrencia en BD).
 *  3. Resolución determinista y acotada de los prospectos con evidencia
 *     atribuida al run Hunter (`evidence.hunter_run_id = run.id`).
 *  4. Análisis secuencial de cada prospecto (REG-50, fixtures, cuota y
 *     plazos en BD), con claves de idempotencia derivadas determinísticamente.
 *
 * Reglas invariantes:
 *  - Nunca usa `service_role` ni almacena el token de sesión.
 *  - Nunca envía mensajes ni habilita fuentes externas.
 *  - Si un paso posterior falla por cuota o plazo global, conserva intacto
 *    el progreso persistido de los pasos previos y reporta estado `partial`.
 */

import { createHash } from "node:crypto";
import { resolveOrganization, type SessionInfo } from "@/lib/auth/session";
import { createProspectAnalysis } from "@/lib/analysis/analyze-prospect";
import type { AnalysisResult } from "@/lib/analysis/rules";
import { createUserDataClient, type DataClient, type DataClientConfig } from "@/lib/data/client";
import { DomainError, RateLimitedError, UnavailableError, toDomainError } from "@/lib/data/errors";
import { Repositories } from "@/lib/data/repositories";
import type { Run } from "@/lib/domain/types";
import { ValidationError, validateIdempotencyKey } from "@/lib/domain/validation";
import { beforeAbort } from "@/lib/hunter/http-policy";
import { runProspectSearch } from "@/lib/hunter/run-prospect-search";
import { resolveWorkerDeadlineMs, resolveWorkerMaxAnalyses, type EnvMap } from "./config";
import { createWorkerLogger, type WorkerLogger } from "./logger";
import {
  WORKER_EVIDENCE_SCAN_LIMIT,
  WORKER_MAX_ANALYSES_MAX,
  WORKER_MAX_ANALYSES_MIN,
  WORKER_MIN_REMAINING_MS,
  type ValidatedWorkerInput,
  type WorkerProspectOutcome,
  type WorkerResult,
  type WorkerStatus,
} from "./types";

const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

const ALLOWED_INPUT_KEYS: ReadonlySet<string> = new Set([
  "campaignId",
  "idempotencyKey",
  "maxAnalyses",
]);

export function validateWorkerInput(input: unknown): ValidatedWorkerInput {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new ValidationError("input", "la entrada del worker debe ser un objeto");
  }
  const record = input as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!ALLOWED_INPUT_KEYS.has(key)) {
      throw new ValidationError(key, "campo no permitido en la entrada del worker");
    }
  }
  const campaignId = record.campaignId;
  if (typeof campaignId !== "string" || !UUID_RE.test(campaignId)) {
    throw new ValidationError("campaignId", "campaignId debe ser un UUID válido");
  }
  const idempotencyKey = validateIdempotencyKey(record.idempotencyKey);
  const maxAnalyses = record.maxAnalyses;
  if (maxAnalyses !== undefined) {
    if (
      typeof maxAnalyses !== "number" ||
      !Number.isInteger(maxAnalyses) ||
      maxAnalyses < WORKER_MAX_ANALYSES_MIN ||
      maxAnalyses > WORKER_MAX_ANALYSES_MAX
    ) {
      throw new ValidationError(
        "maxAnalyses",
        `maxAnalyses debe ser un entero entre ${WORKER_MAX_ANALYSES_MIN} y ${WORKER_MAX_ANALYSES_MAX}`,
      );
    }
  }
  return {
    campaignId: campaignId.toLowerCase(),
    idempotencyKey,
    ...(maxAnalyses !== undefined ? { maxAnalyses } : {}),
  };
}

/**
 * Clave de idempotencia determinista por (workerIdempotencyKey, prospectId).
 * Garantiza que reejecutar el worker con la misma entrada reproduce los mismos
 * análisis sin duplicar registros ni consumir cuota adicional.
 */
export function deriveAnalysisIdempotencyKey(
  workerIdempotencyKey: string,
  prospectId: string,
): string {
  const digest = createHash("sha256")
    .update(`${workerIdempotencyKey}|${prospectId.toLowerCase()}`)
    .digest("hex")
    .slice(0, 40);
  return `wrk-${digest}`;
}

export interface WorkerDependencies {
  env?: EnvMap;
  logger?: WorkerLogger;
  now?: () => number;
  /** Inyección opcional solo para pruebas unitarias deterministas. */
  resolveOrg?: (session: SessionInfo, config: DataClientConfig, signal: AbortSignal) => Promise<{
    organizationId: string;
    db: DataClient;
  }>;
  runSearch?: (repos: Pick<Repositories, "startHunter" | "finishHunter">, input: unknown) => Promise<Run>;
  findRunProspects?: (
    db: DataClient,
    organizationId: string,
    runId: string,
    signal: AbortSignal,
  ) => Promise<string[]>;
  analyzeProspect?: (
    session: SessionInfo,
    config: DataClientConfig,
    input: { prospectId: string; idempotencyKey: string },
  ) => Promise<AnalysisResult>;
}

async function defaultFindRunProspects(
  db: DataClient,
  organizationId: string,
  runId: string,
  signal: AbortSignal,
): Promise<string[]> {
  const { data, error } = await db
    .from("evidence")
    .select("prospect_id,id")
    .eq("organization_id", organizationId)
    .eq("hunter_run_id", runId)
    .order("prospect_id", { ascending: true })
    .order("id", { ascending: true })
    .limit(WORKER_EVIDENCE_SCAN_LIMIT)
    .abortSignal(signal);
  if (error) throw toDomainError(error);

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const row of data ?? []) {
    const id = row.prospect_id.toLowerCase();
    if (!seen.has(id)) {
      seen.add(id);
      unique.push(id);
    }
  }
  return unique;
}

export async function runCampaignWorker(
  session: SessionInfo,
  config: DataClientConfig,
  input: unknown,
  deps: WorkerDependencies = {},
): Promise<WorkerResult> {
  const env = deps.env ?? process.env;
  const logger = deps.logger ?? createWorkerLogger();
  const now = deps.now ?? Date.now;
  const startedAt = now();

  const args = validateWorkerInput(input);
  const deadlineMs = resolveWorkerDeadlineMs(env);
  const envMaxAnalyses = resolveWorkerMaxAnalyses(env);
  const maxAnalyses = Math.min(args.maxAnalyses ?? envMaxAnalyses, WORKER_MAX_ANALYSES_MAX);
  const deadlineAt = startedAt + deadlineMs;

  const remainingMs = () => Math.max(0, deadlineAt - now());
  const stageSignal = () => {
    const rem = remainingMs();
    if (rem <= 0) throw new UnavailableError("plazo global del worker agotado");
    return AbortSignal.timeout(rem);
  };

  logger.log("info", {
    event: "worker.started",
    stage: "init",
    campaignId: args.campaignId,
    deadlineMs,
    maxAnalyses,
  });

  // 1. Derivar organización bajo RLS desde la sesión verificada (nunca del DTO).
  const orgSignal = stageSignal();
  let organizationId: string;
  let db: DataClient;
  try {
    if (deps.resolveOrg) {
      ({ organizationId, db } = await beforeAbort(orgSignal, () => deps.resolveOrg!(session, config, orgSignal)));
    } else {
      db = createUserDataClient({ ...config, retry: false }, session.token);
      const membership = await beforeAbort(orgSignal, () =>
        resolveOrganization(db, session.userId, orgSignal),
      );
      organizationId = membership.organizationId.toLowerCase();
    }
  } catch (error) {
    const domain = orgSignal.aborted ? new UnavailableError("plazo global del worker agotado") : toDomainError(error);
    logger.log("error", {
      event: "worker.failed",
      stage: "auth",
      campaignId: args.campaignId,
      errorCode: domain.code,
      durationMs: Math.max(0, now() - startedAt),
    });
    throw domain;
  }

  // 2. Ejecutar Hunter (búsqueda con fixtures, cuota, idempotencia y concurrencia en BD).
  const repos = new Repositories(db, organizationId, session.userId);
  const executeSearch = deps.runSearch ?? runProspectSearch;
  let run: Run;
  try {
    const hunterSignal = stageSignal();
    run = await beforeAbort(hunterSignal, () =>
      executeSearch(repos, { campaignId: args.campaignId, idempotencyKey: args.idempotencyKey }),
    );
  } catch (error) {
    const domain = toDomainError(error);
    logger.log("error", {
      event: "worker.failed",
      stage: "hunter",
      organizationId,
      campaignId: args.campaignId,
      errorCode: domain.code,
      durationMs: Math.max(0, now() - startedAt),
    });
    throw domain;
  }

  logger.log("info", {
    event: "worker.hunter_completed",
    stage: "hunter",
    organizationId,
    campaignId: args.campaignId,
    runId: run.id,
    runStatus: run.status,
    totalFound: run.totalFound ?? 0,
    costEstimate: run.costEstimate ?? 0,
    errorCode: run.errorCode,
    remainingMs: remainingMs(),
  });

  // Si Hunter terminó fallido o sigue en curso (replay activo), no analizamos evidencia incompleta.
  if (run.status === "failed" || run.status === "running" || run.status === "queued") {
    const status: WorkerStatus = run.status === "failed" ? "failed" : "partial";
    const errorCode =
      run.status === "failed"
        ? (run.errorCode ?? "HUNTER_FAILED")
        : "HUNTER_IN_PROGRESS";
    const result: WorkerResult = {
      status,
      organizationId,
      campaignId: args.campaignId,
      runId: run.id,
      runStatus: run.status,
      idempotencyKey: args.idempotencyKey,
      totalFound: run.totalFound ?? 0,
      totalTargeted: 0,
      totalAnalyzed: 0,
      totalScored: 0,
      totalDrafts: 0,
      totalFailed: 0,
      totalSkipped: 0,
      costEstimate: run.costEstimate ?? 0,
      durationMs: Math.max(0, now() - startedAt),
      errorCode,
      outcomes: [],
    };
    logger.log(status === "failed" ? "error" : "warn", {
      event: "worker.finished",
      stage: "finish",
      organizationId,
      campaignId: args.campaignId,
      runId: run.id,
      runStatus: run.status,
      status: result.status,
      totalFound: result.totalFound,
      totalTargeted: 0,
      totalAnalyzed: 0,
      totalScored: 0,
      totalDrafts: 0,
      totalFailed: 0,
      totalSkipped: 0,
      costEstimate: result.costEstimate,
      durationMs: result.durationMs,
      errorCode: result.errorCode,
    });
    return result;
  }

  // 3. Resolver prospectos atribuidos a este run Hunter (orden determinista y acotado).
  const lookupProspects = deps.findRunProspects ?? defaultFindRunProspects;
  let allRunProspects: string[];
  try {
    const lookupSignal = stageSignal();
    allRunProspects = await beforeAbort(lookupSignal, () =>
      lookupProspects(db, organizationId, run.id, lookupSignal),
    );
  } catch (error) {
    const domain = toDomainError(error);
    const result: WorkerResult = {
      status: "partial",
      organizationId,
      campaignId: args.campaignId,
      runId: run.id,
      runStatus: run.status,
      idempotencyKey: args.idempotencyKey,
      totalFound: run.totalFound ?? 0,
      totalTargeted: 0,
      totalAnalyzed: 0,
      totalScored: 0,
      totalDrafts: 0,
      totalFailed: 0,
      totalSkipped: 0,
      costEstimate: run.costEstimate ?? 0,
      durationMs: Math.max(0, now() - startedAt),
      errorCode: domain.code,
      outcomes: [],
    };
    logger.log("warn", {
      event: "worker.finished",
      stage: "lookup",
      organizationId,
      campaignId: args.campaignId,
      runId: run.id,
      runStatus: run.status,
      status: result.status,
      errorCode: result.errorCode,
      durationMs: result.durationMs,
    });
    return result;
  }

  const targetProspects = allRunProspects.slice(0, maxAnalyses);
  const cappedSkipped = Math.max(0, allRunProspects.length - targetProspects.length);
  const outcomes: WorkerProspectOutcome[] = [];

  const defaultAnalyzer = deps.analyzeProspect ? null : createProspectAnalysis(session, config);
  const runAnalysis =
    deps.analyzeProspect ??
    ((_s: SessionInfo, _c: DataClientConfig, payload: { prospectId: string; idempotencyKey: string }) =>
      defaultAnalyzer!.analyzeProspect(payload));

  let totalAnalyzed = 0;
  let totalScored = 0;
  let totalDrafts = 0;
  let totalFailed = 0;
  let totalSkipped = cappedSkipped;
  let workerErrorCode: string | null =
    run.status === "partial" ? (run.errorCode ?? "HUNTER_PARTIAL") : null;

  if (cappedSkipped > 0 && workerErrorCode === null) {
    workerErrorCode = "WORKER_MAX_ANALYSES_REACHED";
  }

  // 4. Análisis secuencial por prospecto (una operación activa global en BD).
  for (let index = 0; index < targetProspects.length; index++) {
    const prospectId = targetProspects[index]!;
    if (remainingMs() < WORKER_MIN_REMAINING_MS) {
      for (let rest = index; rest < targetProspects.length; rest++) {
        outcomes.push({
          prospectId: targetProspects[rest]!,
          analysisId: null,
          status: "skipped",
          score: null,
          draftId: null,
          errorCode: "WORKER_DEADLINE_EXCEEDED",
        });
        totalSkipped += 1;
      }
      workerErrorCode = workerErrorCode ?? "WORKER_DEADLINE_EXCEEDED";
      break;
    }

    const analysisKey = deriveAnalysisIdempotencyKey(args.idempotencyKey, prospectId);
    try {
      const analysis = await runAnalysis(session, config, {
        prospectId,
        idempotencyKey: analysisKey,
      });

      if (analysis.status === "scored" || analysis.status === "insufficient_evidence") {
        totalAnalyzed += 1;
        if (analysis.status === "scored") {
          totalScored += 1;
          if (analysis.draftId !== null) totalDrafts += 1;
        }
      } else {
        totalFailed += 1;
        workerErrorCode = workerErrorCode ?? analysis.errorCode ?? "ANALYSIS_FAILED";
      }

      outcomes.push({
        prospectId,
        analysisId: analysis.analysisId,
        status: analysis.status,
        score: analysis.score,
        draftId: analysis.draftId,
        errorCode: analysis.errorCode,
      });

      logger.log("info", {
        event: "worker.prospect_analyzed",
        stage: "analysis",
        organizationId,
        campaignId: args.campaignId,
        runId: run.id,
        prospectId,
        analysisId: analysis.analysisId,
        draftId: analysis.draftId ?? undefined,
        status: analysis.status,
        score: analysis.score,
        errorCode: analysis.errorCode,
        remainingMs: remainingMs(),
      });
    } catch (error) {
      const domain = error instanceof DomainError ? error : toDomainError(error);
      if (domain instanceof RateLimitedError) {
        // Cuota diaria de análisis agotada: detener sin corromper los previos.
        for (let rest = index; rest < targetProspects.length; rest++) {
          outcomes.push({
            prospectId: targetProspects[rest]!,
            analysisId: null,
            status: "skipped",
            score: null,
            draftId: null,
            errorCode: "RATE_LIMITED",
          });
          totalSkipped += 1;
        }
        workerErrorCode = workerErrorCode ?? "RATE_LIMITED";
        logger.log("warn", {
          event: "worker.quota_exhausted",
          stage: "analysis",
          organizationId,
          campaignId: args.campaignId,
          runId: run.id,
          prospectId,
          errorCode: "RATE_LIMITED",
        });
        break;
      }

      totalFailed += 1;
      workerErrorCode = workerErrorCode ?? domain.code;
      outcomes.push({
        prospectId,
        analysisId: null,
        status: "error",
        score: null,
        draftId: null,
        errorCode: domain.code,
      });
      logger.log("warn", {
        event: "worker.prospect_failed",
        stage: "analysis",
        organizationId,
        campaignId: args.campaignId,
        runId: run.id,
        prospectId,
        errorCode: domain.code,
        remainingMs: remainingMs(),
      });
    }
  }

  const finalStatus: WorkerStatus =
    run.status === "completed" && totalFailed === 0 && totalSkipped === 0
      ? "completed"
      : "partial";

  const result: WorkerResult = {
    status: finalStatus,
    organizationId,
    campaignId: args.campaignId,
    runId: run.id,
    runStatus: run.status,
    idempotencyKey: args.idempotencyKey,
    totalFound: run.totalFound ?? 0,
    totalTargeted: targetProspects.length,
    totalAnalyzed,
    totalScored,
    totalDrafts,
    totalFailed,
    totalSkipped,
    costEstimate: run.costEstimate ?? 0,
    durationMs: Math.max(0, now() - startedAt),
    errorCode: workerErrorCode,
    outcomes,
  };

  logger.log(finalStatus === "completed" ? "info" : "warn", {
    event: "worker.finished",
    stage: "finish",
    organizationId,
    campaignId: args.campaignId,
    runId: run.id,
    runStatus: run.status,
    status: result.status,
    totalFound: result.totalFound,
    totalTargeted: result.totalTargeted,
    totalAnalyzed: result.totalAnalyzed,
    totalScored: result.totalScored,
    totalDrafts: result.totalDrafts,
    totalFailed: result.totalFailed,
    totalSkipped: result.totalSkipped,
    costEstimate: result.costEstimate,
    durationMs: result.durationMs,
    errorCode: result.errorCode,
  });

  return result;
}
