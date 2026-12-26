import { describe, expect, it, vi } from "vitest";
import type { AnalysisResult } from "@/lib/analysis/rules";
import type { SessionInfo } from "@/lib/auth/session";
import type { DataClient, DataClientConfig } from "@/lib/data/client";
import { ConflictError, ForbiddenError, RateLimitedError, UnavailableError } from "@/lib/data/errors";
import type { Run } from "@/lib/domain/types";
import { ValidationError } from "@/lib/domain/validation";
import {
  isAwsRuntime,
  isSchedulerEnabled,
  resolveRuntimeDataConfig,
  resolveWorkerDeadlineMs,
  resolveWorkerMaxAnalyses,
} from "./config";
import {
  DEFAULT_EVENTBRIDGE_SCHEDULE,
  createWorkerLambdaHandler,
  parseLambdaEvent,
} from "./lambda-handler";
import { createWorkerLogger, sanitizeWorkerLog } from "./logger";
import {
  deriveAnalysisIdempotencyKey,
  runCampaignWorker,
  validateWorkerInput,
} from "./run-campaign-worker";

const ORG_ID = "11111111-1111-1111-1111-111111111111";
const CAMPAIGN_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const RUN_ID = "bbbbbbbb-0000-0000-0000-000000000001";
const PROSPECT_1 = "cccccccc-0000-0000-0000-000000000001";
const PROSPECT_2 = "cccccccc-0000-0000-0000-000000000002";
const PROSPECT_3 = "cccccccc-0000-0000-0000-000000000003";

const FAKE_SESSION: SessionInfo = {
  userId: "user-owner-a",
  email: "owner-a@example.test",
  name: "Owner A",
  token: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLW93bmVyLWEifQ.signature-no-log",
};

const LOCAL_CONFIG: DataClientConfig = {
  url: "http://localhost:3001",
  publishableKey: "hpk_v1.local",
  local: true,
};

function makeRun(overrides: Partial<Run> = {}): Run {
  return {
    id: RUN_ID,
    organizationId: ORG_ID,
    campaignId: CAMPAIGN_ID,
    idempotencyKey: "worker-e2e-1",
    status: "completed",
    startedAt: "2026-12-26T10:00:00Z",
    finishedAt: "2026-12-26T10:00:01Z",
    totalFound: 2,
    totalScored: 0,
    costEstimate: 0,
    errorCode: null,
    createdAt: "2026-12-26T10:00:00Z",
    updatedAt: "2026-12-26T10:00:01Z",
    ...overrides,
  };
}

function makeAnalysis(prospectId: string, score: number | null, draftId: string | null): AnalysisResult {
  return {
    analysisId: `dddddddd-0000-0000-0000-${prospectId.slice(-12)}`,
    prospectId,
    status: score === null ? "insufficient_evidence" : "scored",
    findings: [],
    score,
    scoreReasons: [],
    draftId,
    provenance: "synthetic",
    scoreVersion: "reg50-v1",
    errorCode: null,
  };
}

describe("REG-52 · config y límites", () => {
  it("aplica defaults seguros y valida rangos estrictos de plazo y análisis", () => {
    expect(resolveWorkerDeadlineMs({})).toBe(60_000);
    expect(resolveWorkerDeadlineMs({ WORKER_DEADLINE_MS: "15000" })).toBe(15_000);
    expect(() => resolveWorkerDeadlineMs({ WORKER_DEADLINE_MS: "500" })).toThrow(UnavailableError);
    expect(() => resolveWorkerDeadlineMs({ WORKER_DEADLINE_MS: "120001" })).toThrow(UnavailableError);
    expect(() => resolveWorkerDeadlineMs({ WORKER_DEADLINE_MS: "abc" })).toThrow(UnavailableError);

    expect(resolveWorkerMaxAnalyses({})).toBe(20);
    expect(resolveWorkerMaxAnalyses({ WORKER_MAX_ANALYSES: "5" })).toBe(5);
    expect(() => resolveWorkerMaxAnalyses({ WORKER_MAX_ANALYSES: "0" })).toThrow(UnavailableError);
    expect(() => resolveWorkerMaxAnalyses({ WORKER_MAX_ANALYSES: "21" })).toThrow(UnavailableError);
  });

  it("mantiene el scheduler apagado por defecto salvo igualdad exacta 'true'", () => {
    expect(isSchedulerEnabled({})).toBe(false);
    expect(isSchedulerEnabled({ SCHEDULER_ENABLED: "false" })).toBe(false);
    expect(isSchedulerEnabled({ SCHEDULER_ENABLED: "1" })).toBe(false);
    expect(isSchedulerEnabled({ SCHEDULER_ENABLED: "TRUE" })).toBe(false);
    expect(isSchedulerEnabled({ SCHEDULER_ENABLED: "true" })).toBe(true);
  });

  it("en modo AWS falla cerrado ante ausencia, HTTP, loopback o clave local", () => {
    expect(isAwsRuntime({})).toBe(false);
    expect(isAwsRuntime({ AMPLIFY_RUNTIME: "aws" })).toBe(true);
    expect(isAwsRuntime({ AWS_LAMBDA_FUNCTION_NAME: "regrowcode-worker" })).toBe(true);

    expect(() => resolveRuntimeDataConfig({ AMPLIFY_RUNTIME: "aws" })).toThrow(UnavailableError);
    expect(() =>
      resolveRuntimeDataConfig({
        AMPLIFY_RUNTIME: "aws",
        AMPLIFY_BACKEND_URL: "http://localhost:3001",
        AMPLIFY_BACKEND_PUBLISHABLE_KEY: "hpk_live_12345678",
      }),
    ).toThrow(UnavailableError);
    expect(() =>
      resolveRuntimeDataConfig({
        AMPLIFY_RUNTIME: "aws",
        AMPLIFY_BACKEND_URL: "http://api.example.com",
        AMPLIFY_BACKEND_PUBLISHABLE_KEY: "hpk_live_12345678",
      }),
    ).toThrow(UnavailableError);
    expect(() =>
      resolveRuntimeDataConfig({
        AWS_LAMBDA_FUNCTION_NAME: "fn",
        AMPLIFY_BACKEND_URL: "https://api.regrowcode.example",
        AMPLIFY_BACKEND_PUBLISHABLE_KEY: "hpk_v1.local",
      }),
    ).toThrow(UnavailableError);

    expect(
      resolveRuntimeDataConfig({
        AMPLIFY_RUNTIME: "aws",
        AMPLIFY_BACKEND_URL: "https://api.regrowcode.example",
        AMPLIFY_BACKEND_PUBLISHABLE_KEY: "pk_live_real_branch_key",
      }),
    ).toEqual({
      url: "https://api.regrowcode.example",
      publishableKey: "pk_live_real_branch_key",
      local: false,
    });
  });
});

describe("REG-52 · logger sin PII ni secretos", () => {
  it("filtra estrictamente por allowlist y redacta valores sensibles accidentales", () => {
    const clean = sanitizeWorkerLog(
      "info",
      {
        event: "worker.finished",
        organizationId: ORG_ID,
        totalDrafts: 1,
        email: "owner@regrowcode.com",
        password: "secret-password",
        token: FAKE_SESSION.token,
        body: "[BORRADOR SINTÉTICO · NO ENVIAR] Hola",
        excerpt: "Texto web no confiable",
        errorCode: "Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
        stage: "a".repeat(64),
      },
      "2026-12-26T10:00:00.000Z",
    );

    expect(clean.organizationId).toBe(ORG_ID);
    expect(clean.totalDrafts).toBe(1);
    expect(clean.email).toBeUndefined();
    expect(clean.password).toBeUndefined();
    expect(clean.token).toBeUndefined();
    expect(clean.body).toBeUndefined();
    expect(clean.excerpt).toBeUndefined();
    expect(clean.errorCode).toBe("[REDACTED]");
    expect(clean.stage).toBe("[REDACTED]");
  });
});

describe("REG-52 · runCampaignWorker (orquestación, idempotencia y fallos)", () => {
  it("valida entrada con claves exactas y deriva claves de análisis deterministas", () => {
    expect(validateWorkerInput({ campaignId: CAMPAIGN_ID, idempotencyKey: "wk-1" })).toEqual({
      campaignId: CAMPAIGN_ID,
      idempotencyKey: "wk-1",
    });
    expect(() =>
      validateWorkerInput({ campaignId: CAMPAIGN_ID, idempotencyKey: "wk-1", organizationId: ORG_ID }),
    ).toThrow(ValidationError);
    expect(() =>
      validateWorkerInput({ campaignId: "no-uuid", idempotencyKey: "wk-1" }),
    ).toThrow(ValidationError);
    expect(() =>
      validateWorkerInput({ campaignId: CAMPAIGN_ID, idempotencyKey: "wk-1", maxAnalyses: 99 }),
    ).toThrow(ValidationError);

    const k1 = deriveAnalysisIdempotencyKey("wk-1", PROSPECT_1);
    const k1Repeat = deriveAnalysisIdempotencyKey("wk-1", PROSPECT_1.toUpperCase());
    const k2 = deriveAnalysisIdempotencyKey("wk-1", PROSPECT_2);
    expect(k1).toBe(k1Repeat);
    expect(k1).not.toBe(k2);
    expect(k1).toMatch(/^wrk-[0-9a-f]{40}$/u);
  });

  it("ejecuta flujo completo Hunter → Análisis → Borrador sin filtrar PII en logs", async () => {
    const lines: string[] = [];
    const logger = createWorkerLogger({ sink: (line) => lines.push(line) });
    const analyzedKeys: string[] = [];

    const result = await runCampaignWorker(
      FAKE_SESSION,
      LOCAL_CONFIG,
      { campaignId: CAMPAIGN_ID, idempotencyKey: "wk-e2e-happy" },
      {
        logger,
        resolveOrg: async () => ({ organizationId: ORG_ID, db: {} as DataClient }),
        runSearch: async () => makeRun({ totalFound: 2 }),
        findRunProspects: async () => [PROSPECT_1, PROSPECT_2],
        analyzeProspect: async (_s, _c, input) => {
          analyzedKeys.push(input.idempotencyKey);
          return input.prospectId === PROSPECT_1
            ? makeAnalysis(PROSPECT_1, 90, "eeeeeeee-0000-0000-0000-000000000001")
            : makeAnalysis(PROSPECT_2, 50, null);
        },
      },
    );

    expect(result.status).toBe("completed");
    expect(result.totalFound).toBe(2);
    expect(result.totalTargeted).toBe(2);
    expect(result.totalAnalyzed).toBe(2);
    expect(result.totalScored).toBe(2);
    expect(result.totalDrafts).toBe(1);
    expect(result.totalFailed).toBe(0);
    expect(result.totalSkipped).toBe(0);
    expect(result.errorCode).toBeNull();
    expect(analyzedKeys).toEqual([
      deriveAnalysisIdempotencyKey("wk-e2e-happy", PROSPECT_1),
      deriveAnalysisIdempotencyKey("wk-e2e-happy", PROSPECT_2),
    ]);

    const joinedLogs = lines.join("\n");
    expect(joinedLogs).not.toContain(FAKE_SESSION.email!);
    expect(joinedLogs).not.toContain(FAKE_SESSION.token);
    expect(joinedLogs).not.toContain("Owner A");
    expect(lines.length).toBeGreaterThanOrEqual(4);
  });

  it("devuelve failed sin lanzar análisis cuando Hunter termina en failed", async () => {
    const analyzeMock = vi.fn();
    const result = await runCampaignWorker(
      FAKE_SESSION,
      LOCAL_CONFIG,
      { campaignId: CAMPAIGN_ID, idempotencyKey: "wk-fail" },
      {
        logger: createWorkerLogger({ sink: () => {} }),
        resolveOrg: async () => ({ organizationId: ORG_ID, db: {} as DataClient }),
        runSearch: async () => makeRun({ status: "failed", totalFound: 0, errorCode: "SEARCH_TIMEOUT" }),
        analyzeProspect: analyzeMock,
      },
    );

    expect(result.status).toBe("failed");
    expect(result.errorCode).toBe("SEARCH_TIMEOUT");
    expect(result.totalAnalyzed).toBe(0);
    expect(analyzeMock).not.toHaveBeenCalled();
  });

  it("corta limpiamente al agotar plazo global o cuota diaria preservando progreso previo", async () => {
    let fakeNow = 1_000_000;
    const resultDeadline = await runCampaignWorker(
      FAKE_SESSION,
      LOCAL_CONFIG,
      { campaignId: CAMPAIGN_ID, idempotencyKey: "wk-deadline" },
      {
        env: { WORKER_DEADLINE_MS: "1000" },
        logger: createWorkerLogger({ sink: () => {} }),
        now: () => fakeNow,
        resolveOrg: async () => ({ organizationId: ORG_ID, db: {} as DataClient }),
        runSearch: async () => makeRun({ totalFound: 2 }),
        findRunProspects: async () => [PROSPECT_1, PROSPECT_2],
        analyzeProspect: async (_s, _c, input) => {
          fakeNow += 900; // Deja < 250ms para el segundo prospecto.
          return makeAnalysis(input.prospectId, 90, "eeeeeeee-0000-0000-0000-000000000001");
        },
      },
    );

    expect(resultDeadline.status).toBe("partial");
    expect(resultDeadline.totalAnalyzed).toBe(1);
    expect(resultDeadline.totalSkipped).toBe(1);
    expect(resultDeadline.errorCode).toBe("WORKER_DEADLINE_EXCEEDED");

    const resultQuota = await runCampaignWorker(
      FAKE_SESSION,
      LOCAL_CONFIG,
      { campaignId: CAMPAIGN_ID, idempotencyKey: "wk-quota" },
      {
        logger: createWorkerLogger({ sink: () => {} }),
        resolveOrg: async () => ({ organizationId: ORG_ID, db: {} as DataClient }),
        runSearch: async () => makeRun({ totalFound: 3 }),
        findRunProspects: async () => [PROSPECT_1, PROSPECT_2, PROSPECT_3],
        analyzeProspect: async (_s, _c, input) => {
          if (input.prospectId === PROSPECT_1) {
            return makeAnalysis(PROSPECT_1, 90, "eeeeeeee-0000-0000-0000-000000000001");
          }
          throw new RateLimitedError("cuota agotada");
        },
      },
    );

    expect(resultQuota.status).toBe("partial");
    expect(resultQuota.totalAnalyzed).toBe(1);
    expect(resultQuota.totalSkipped).toBe(2);
    expect(resultQuota.errorCode).toBe("RATE_LIMITED");
  });

  it("respeta maxAnalyses y no oculta errores de dominio de Hunter (conflicto/permiso)", async () => {
    const capped = await runCampaignWorker(
      FAKE_SESSION,
      LOCAL_CONFIG,
      { campaignId: CAMPAIGN_ID, idempotencyKey: "wk-cap", maxAnalyses: 1 },
      {
        logger: createWorkerLogger({ sink: () => {} }),
        resolveOrg: async () => ({ organizationId: ORG_ID, db: {} as DataClient }),
        runSearch: async () => makeRun({ totalFound: 2 }),
        findRunProspects: async () => [PROSPECT_1, PROSPECT_2],
        analyzeProspect: async (_s, _c, input) => makeAnalysis(input.prospectId, 50, null),
      },
    );
    expect(capped.status).toBe("partial");
    expect(capped.totalTargeted).toBe(1);
    expect(capped.totalSkipped).toBe(1);
    expect(capped.errorCode).toBe("WORKER_MAX_ANALYSES_REACHED");

    await expect(
      runCampaignWorker(
        FAKE_SESSION,
        LOCAL_CONFIG,
        { campaignId: CAMPAIGN_ID, idempotencyKey: "wk-conflict" },
        {
          logger: createWorkerLogger({ sink: () => {} }),
          resolveOrg: async () => ({ organizationId: ORG_ID, db: {} as DataClient }),
          runSearch: async () => {
            throw new ConflictError("ejecución activa");
          },
        },
      ),
    ).rejects.toBeInstanceOf(ConflictError);
  });
});

describe("REG-52 · Lambda handler y EventBridge Scheduler (apagado por defecto)", () => {
  it("declara EventBridge DISABLED, sin reintentos automáticos y concurrencia 1", () => {
    expect(DEFAULT_EVENTBRIDGE_SCHEDULE.state).toBe("DISABLED");
    expect(DEFAULT_EVENTBRIDGE_SCHEDULE.maxConcurrency).toBe(1);
    expect(DEFAULT_EVENTBRIDGE_SCHEDULE.retryPolicy.maximumRetryAttempts).toBe(0);
  });

  it("rechaza invocación programada cuando SCHEDULER_ENABLED no es 'true' sin tocar BD", async () => {
    const resolveSession = vi.fn();
    const executeWorker = vi.fn();
    const handler = createWorkerLambdaHandler({
      env: {},
      logger: createWorkerLogger({ sink: () => {} }),
      resolveSession,
      executeWorker,
    });

    const response = await handler({
      trigger: "scheduled",
      campaignId: CAMPAIGN_ID,
      scheduleWindow: "2026-12-26",
    });

    expect(response).toEqual({
      ok: false,
      statusCode: 403,
      errorCode: "SCHEDULER_DISABLED",
    });
    expect(resolveSession).not.toHaveBeenCalled();
    expect(executeWorker).not.toHaveBeenCalled();
  });

  it("incluso con SCHEDULER_ENABLED=true falla cerrado sin identidad de ejecución aprobada", async () => {
    const executeWorker = vi.fn();
    const handler = createWorkerLambdaHandler({
      env: { SCHEDULER_ENABLED: "true" },
      logger: createWorkerLogger({ sink: () => {} }),
      config: LOCAL_CONFIG,
      resolveSession: async () => null,
      executeWorker,
    });

    const response = await handler({
      trigger: "scheduled",
      campaignId: CAMPAIGN_ID,
      scheduleWindow: "2026-12-26",
    });

    expect(response).toEqual({
      ok: false,
      statusCode: 403,
      errorCode: "EXECUTION_IDENTITY_UNAVAILABLE",
    });
    expect(executeWorker).not.toHaveBeenCalled();
  });

  it("valida eventos Lambda, bloquea credenciales embebidas y traduce errores a allowlist", async () => {
    expect(() =>
      parseLambdaEvent({
        trigger: "manual",
        campaignId: CAMPAIGN_ID,
        idempotencyKey: "wk-1",
        token: "no-permitido",
      }),
    ).toThrow(ValidationError);

    const handler = createWorkerLambdaHandler({
      env: {},
      logger: createWorkerLogger({ sink: () => {} }),
      config: LOCAL_CONFIG,
      resolveSession: async () => FAKE_SESSION,
      executeWorker: async () => {
        throw new ForbiddenError("detalle interno sensible");
      },
    });

    const res = await handler({
      trigger: "manual",
      campaignId: CAMPAIGN_ID,
      idempotencyKey: "wk-1",
    });
    expect(res).toEqual({ ok: false, statusCode: 403, errorCode: "FORBIDDEN" });
  });
});
