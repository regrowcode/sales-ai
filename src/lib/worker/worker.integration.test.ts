/**
 * REG-52 (S6) · Tests de integración E2E del worker integrado contra stack local real.
 *
 * Se ejecuta con `pnpm test:integration:db -- worker` (stack desechable propio,
 * sin mocks ni gasto externo). Valida:
 *  1. Flujo E2E completo con fixtures: Hunter → Research/Scoring → Draft oficial,
 *     con coste 0, prefijo `[BORRADOR SINTÉTICO · NO ENVIAR]`, estado `pending_review`
 *     y logs JSON estructurados sin PII ni secretos.
 *  2. Idempotencia E2E: repetir la misma clave devuelve el mismo `runId`, los
 *     mismos `analysisId` y `draftId`, sin duplicar filas en PostgreSQL.
 *  3. Aislamiento por organización (RLS): un usuario de la org B no puede lanzar
 *     el worker sobre la campaña de la org A ni leer sus resultados.
 *  4. EventBridge Scheduler apagado por defecto (`SCHEDULER_DISABLED` → 403, cero runs).
 */

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signInWithPassword, type SessionInfo } from "@/lib/auth/session";
import { createUserDataClient, type DataClient } from "@/lib/data/client";
import { Repositories } from "@/lib/data/repositories";
import { assertStackOwned, loadOwnedStack, ownedStackContainer } from "@/lib/data/stack-check";
import { generateIdempotencyKey } from "@/lib/domain/idempotency";
import { createWorkerLambdaHandler } from "./lambda-handler";
import { createWorkerLogger } from "./logger";
import { runCampaignWorker } from "./run-campaign-worker";

const { config, state } = loadOwnedStack();

function loadPasswords(nonce: string): Record<string, string> {
  const path = join(process.cwd(), ".secrets", `test-users-${nonce}.json`);
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
  } catch {
    throw new Error("No se encontró .secrets/test-users-<nonce>.json. Ejecuta: pnpm db:setup");
  }
}

const PASSWORDS = loadPasswords(state.nonce);

function installWorkerKey(): string {
  const key = randomBytes(32).toString("hex");
  execFileSync(
    "docker",
    ["exec", "-i", ownedStackContainer(state), "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-U", "amplify_admin", "-d", "amplify"],
    {
      input: `CREATE TEMP TABLE ephemeral_worker_key (key bytea);
COPY ephemeral_worker_key FROM STDIN;
\\\\x${key}
\\.
INSERT INTO hunter_private.authority (mac_key) SELECT key FROM ephemeral_worker_key
ON CONFLICT (singleton) DO UPDATE SET mac_key = excluded.mac_key;
`,
      stdio: ["pipe", "ignore", "ignore"],
      timeout: 5_000,
    },
  );
  return key;
}

interface OrgActor {
  email: string;
  session: SessionInfo;
  db: DataClient;
  orgId: string;
  campaignId: string;
  repos: Repositories;
}

async function setupActor(email: string): Promise<OrgActor> {
  const session = await signInWithPassword(config, email, PASSWORDS[email]!);
  const db = createUserDataClient(config, session.token);
  const { data, error } = await db
    .from("organization_member")
    .select("organization_id")
    .eq("user_id", session.userId)
    .single();
  if (error || !data) throw new Error(`setup incompleto para ${email}`);
  const orgId = data.organization_id;
  const repos = new Repositories(db, orgId, session.userId);
  const campaigns = await repos.listCampaigns({ limit: 1 });
  if (campaigns.length === 0) throw new Error(`sin campañas para ${email}`);
  return { email, session, db, orgId, campaignId: campaigns[0]!.id, repos };
}

let ownerA: OrgActor;
let ownerB: OrgActor;
let previousHunterKey: string | undefined;
let installedKey: string;

beforeAll(async () => {
  assertStackOwned(state);
  previousHunterKey = process.env.HUNTER_RPC_KEY;
  installedKey = installWorkerKey();
  process.env.HUNTER_RPC_KEY = installedKey;
  ownerA = await setupActor("owner-a@example.test");
  ownerB = await setupActor("owner-b@example.test");
}, 30_000);

afterAll(() => {
  if (previousHunterKey === undefined) delete process.env.HUNTER_RPC_KEY;
  else process.env.HUNTER_RPC_KEY = previousHunterKey;
});

describe("REG-52 · worker integrado E2E (PostgreSQL + RLS real)", () => {
  it("ejecuta Hunter → Research/Scoring → Draft E2E, sin PII en logs y con replay idempotente", async () => {
    const key = generateIdempotencyKey("reg52-e2e");
    const logLines: string[] = [];
    const logger = createWorkerLogger({ sink: (line) => logLines.push(line) });

    const handler = createWorkerLambdaHandler({
      env: { WORKER_DEADLINE_MS: "30000", WORKER_MAX_ANALYSES: "20" },
      logger,
      config,
      resolveSession: async () => ownerA.session,
    });

    const first = await handler({
      trigger: "manual",
      campaignId: ownerA.campaignId,
      idempotencyKey: key,
    });

    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error(`fallo inesperado: ${first.errorCode}`);

    const r1 = first.result;
    expect(r1.status).toBe("completed");
    expect(r1.organizationId).toBe(ownerA.orgId);
    expect(r1.campaignId).toBe(ownerA.campaignId);
    expect(r1.runStatus).toBe("completed");
    expect(r1.totalFound).toBe(2);
    expect(r1.totalTargeted).toBe(2);
    expect(r1.totalAnalyzed).toBe(2);
    expect(r1.totalScored).toBe(2);
    expect(r1.totalDrafts).toBe(1);
    expect(r1.totalFailed).toBe(0);
    expect(r1.totalSkipped).toBe(0);
    expect(r1.costEstimate).toBe(0);
    expect(r1.errorCode).toBeNull();

    const scores = r1.outcomes.map((o) => o.score).sort((a, b) => (a ?? -1) - (b ?? -1));
    expect(scores).toEqual([50, 90]);

    const draftOutcome = r1.outcomes.find((o) => o.draftId !== null);
    expect(draftOutcome?.score).toBe(90);
    const draft = await ownerA.repos.getAnalysisDraft(draftOutcome!.draftId!);
    expect(draft.status).toBe("pending_review");
    expect(draft.provenance).toBe("synthetic");
    expect(draft.body.startsWith("[BORRADOR SINTÉTICO · NO ENVIAR]")).toBe(true);
    expect(draft.evidenceIds.length).toBeGreaterThan(0);

    // Logs estructurados sin PII ni secretos.
    const serialized = logLines.join("\n");
    expect(serialized).not.toContain(ownerA.email);
    expect(serialized).not.toContain(ownerA.session.token);
    expect(serialized).not.toContain(installedKey);
    expect(serialized).not.toContain("[BORRADOR SINTÉTICO");
    expect(serialized).not.toContain("hunter.example");

    // Conteos antes del replay.
    const runsBefore = await ownerA.repos.listRuns({ limit: 50 });
    const draftsBefore = await ownerA.repos.listAnalysisDrafts(undefined, { limit: 50 });

    // Replay idempotente con la MISMA entrada: cero duplicados.
    const second = await runCampaignWorker(
      ownerA.session,
      config,
      { campaignId: ownerA.campaignId, idempotencyKey: key },
      { logger: createWorkerLogger({ sink: () => {} }) },
    );

    expect(second.status).toBe("completed");
    expect(second.runId).toBe(r1.runId);
    expect(second.totalAnalyzed).toBe(2);
    expect(second.totalDrafts).toBe(1);
    expect(second.outcomes.map((o) => o.analysisId)).toEqual(r1.outcomes.map((o) => o.analysisId));
    expect(second.outcomes.map((o) => o.draftId)).toEqual(r1.outcomes.map((o) => o.draftId));

    const runsAfter = await ownerA.repos.listRuns({ limit: 50 });
    const draftsAfter = await ownerA.repos.listAnalysisDrafts(undefined, { limit: 50 });
    expect(runsAfter.length).toBe(runsBefore.length);
    expect(draftsAfter.length).toBe(draftsBefore.length);
  }, 30_000);

  it("aisla organizaciones (org B no puede ejecutar sobre campaña de org A) y rechaza scheduler apagado", async () => {
    const runsBeforeB = await ownerB.repos.listRuns({ limit: 50 });

    const handlerB = createWorkerLambdaHandler({
      env: {},
      logger: createWorkerLogger({ sink: () => {} }),
      config,
      resolveSession: async () => ownerB.session,
    });

    // Intento cruzado sobre la campaña de org A: rechazado por RLS/BD.
    const crossOrg = await handlerB({
      trigger: "manual",
      campaignId: ownerA.campaignId,
      idempotencyKey: generateIdempotencyKey("reg52-cross"),
    });
    expect(crossOrg.ok).toBe(false);
    if (!crossOrg.ok) {
      expect([403, 404]).toContain(crossOrg.statusCode);
    }

    // EventBridge Scheduler apagado por defecto: 403 SCHEDULER_DISABLED, cero runs.
    const scheduled = await handlerB({
      trigger: "scheduled",
      campaignId: ownerB.campaignId,
      scheduleWindow: "2026-12-26",
    });
    expect(scheduled).toEqual({
      ok: false,
      statusCode: 403,
      errorCode: "SCHEDULER_DISABLED",
    });

    const runsAfterB = await ownerB.repos.listRuns({ limit: 50 });
    expect(runsAfterB.length).toBe(runsBeforeB.length);
  }, 15_000);
});
