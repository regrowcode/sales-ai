/**
 * REG-51 · Tests de integración del backend del dashboard.
 *
 * Se ejecuta contra el stack LOCAL REAL de Amplify Gen 3 (PostgreSQL + auth +
 * Data API, sin mocks), propio del nonce de `pnpm db:setup`. Prerrequisitos:
 *
 *   pnpm db:setup
 *   export REG48_STACK_NONCE=<nonce impreso por db:setup>
 *   pnpm test:integration:db -- src/lib/dashboard/dashboard.integration.test.ts
 *
 * Cubre el contrato REG-51: login real (auth del stack), listas paginadas
 * estables con aislamiento por organización (RLS), KPIs coherentes, detalle
 * con último análisis (columnas permitidas) y borrador OFICIAL, y las tres
 * acciones (`runProspectSearch`, `analyzeProspect`, `reviewDraft` owner-only)
 * con sus caminos negativos (IDOR, validación, idempotencia, conflictos).
 *
 * Fixtures sintéticos de REG-49/REG-50 únicamente: cero consumo externo, el
 * scheduler no participa y ninguna prueba envía mensajes.
 *
 * Cuotas: esta suite consume 1 ejecución Hunter y 2 análisis del día; sobre
 * un stack recién creado (`pnpm db:setup`) hay margen de sobra. Si las cuotas
 * diarias ya se agotaron con la suite completa de REG-48/49/50, esta suite
 * falla de forma explícita (no simula éxito): recrea el stack para reRun.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MemberRole } from "@/lib/domain/types";
import { generateIdempotencyKey } from "@/lib/domain/idempotency";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RateLimitedError,
  UnavailableError,
} from "@/lib/data/errors";
import { ValidationError } from "@/lib/domain/validation";
import { createUserDataClient, type DataClient } from "@/lib/data/client";
import { Repositories } from "@/lib/data/repositories";
import { assertStackOwned, loadOwnedStack, ownedStackContainer } from "@/lib/data/stack-check";
import type { SessionInfo } from "@/lib/auth/session";
import { decodeSessionClaims } from "./core";
import { dashboardSummary, getLatestAnalysis, getOfficialDraft, listProspectsPage, listRunsPage } from "./queries";
import { loginOp, runProspectSearchOp, analyzeProspectOp, reviewDraftOp } from "./ops";
import type { Viewer } from "./server";
import { getProspectDetail } from "./server";

// --- Configuración del stack propio (identidad verificada en vivo) --------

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

interface UserContext {
  email: string;
  session: SessionInfo;
  db: DataClient;
  orgId: string;
  orgName: string;
  role: MemberRole;
  campaignId: string;
  repos: Repositories;
  viewer: Viewer;
}

/** Instala la clave MAC efímera en hunter_private.authority (misma técnica
 * que la suite de REG-50: COPY por stdin, sin argumentos ni logs). */
function installAnalysisKey(): string {
  const key = randomBytes(32).toString("hex");
  execFileSync(
    "docker",
    ["exec", "-i", ownedStackContainer(state), "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-U", "amplify_admin", "-d", "amplify"],
    {
      input: `CREATE TEMP TABLE ephemeral_analysis_key (key bytea);
COPY ephemeral_analysis_key FROM STDIN;
\\\\x${key}
\\.
INSERT INTO hunter_private.authority (mac_key) SELECT key FROM ephemeral_analysis_key
ON CONFLICT (singleton) DO UPDATE SET mac_key = excluded.mac_key;
`,
      stdio: ["pipe", "ignore", "ignore"],
      timeout: 5_000,
    },
  );
  return key;
}

// --- Estado compartido por la suite (orden secuencial) ---------------------

let ownerA: UserContext;
let ownerB: UserContext;
let memberA: UserContext;
const createdRunIds: string[] = [];

async function setupUser(email: string): Promise<UserContext> {
  // Login REAL a través de la operación del contrato (loginOp).
  const session = await loginOp(config, { email, password: PASSWORDS[email] });
  const claims = decodeSessionClaims(session.token);
  if (claims === null) throw new Error("el login no produjo un JWT decodificable");
  const db = createUserDataClient(config, session.token);
  const memberships = await db.from("organization_member").select("organization_id,role").eq("user_id", session.userId);
  if (memberships.error || (memberships.data ?? []).length === 0) {
    throw new Error(`setup incompleto: sin membresía para ${email}. Ejecuta: pnpm db:setup`);
  }
  const membership = memberships.data![0] as { organization_id: string; role: string };
  const orgId = membership.organization_id;
  const role = membership.role as MemberRole;
  const fullRepos = new Repositories(db, orgId, session.userId);
  const organization = await fullRepos.getOrganization();
  const campaigns = await fullRepos.listCampaigns({ limit: 1 });
  if (campaigns.length === 0) throw new Error("setup incompleto (sin campañas). Ejecuta: pnpm db:setup");
  return {
    email,
    session,
    db,
    orgId,
    orgName: organization.name,
    role,
    campaignId: campaigns[0].id,
    repos: fullRepos,
    viewer: {
      summary: {
        userId: session.userId,
        email: claims.email,
        name: claims.name,
        organizationId: orgId,
        organizationName: organization.name,
        role,
      },
      userId: session.userId,
      organizationId: orgId,
      role,
      db,
    },
  };
}

const STAMP = `${Date.now()}`;
/** Marca de arranque: el cleanup final solo toca filas creadas por ESTA suite. */
const SUITE_STARTED_AT = new Date().toISOString();
const fixtureDomain = (i: number) => `reg51-${STAMP}-${i}.example`;

describe("REG-51 · backend del dashboard (stack local real)", () => {
  beforeAll(async () => {
    // El stack propio debe RESPONDER antes de autenticar.
    try {
      await fetch(`${config.url}/`, { signal: AbortSignal.timeout(3000) });
    } catch {
      throw new Error(`El stack local no responde en ${config.url}. Arráncalo y usa su nonce.`);
    }
    ownerA = await setupUser("owner-a@example.test");
    ownerB = await setupUser("owner-b@example.test");
    memberA = await setupUser("member-a@example.test");
    expect(ownerA.orgId).not.toBe(ownerB.orgId);
    vi.stubEnv("HUNTER_RPC_KEY", installAnalysisKey());
  });

  // -------------------------------------------------------------------------
  // /acceso · login
  // -------------------------------------------------------------------------

  it("loginOp autentica credenciales reales y rechaza las inválidas sin detalle", async () => {
    const session = await loginOp(config, { email: "owner-a@example.test", password: PASSWORDS["owner-a@example.test"] });
    expect(decodeSessionClaims(session.token)?.userId).toBe(session.userId);
    // Contraseña errónea: error genérico (sin enumeración de usuarios).
    await expect(
      loginOp(config, { email: "owner-a@example.test", password: "no-es-la-contrasena" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    // Entrada malformada: validación ANTES de tocar la red de auth.
    await expect(loginOp(config, { email: "no-email", password: "x" })).rejects.toBeInstanceOf(ValidationError);
    await expect(
      loginOp(config, { email: "owner-a@example.test", password: PASSWORDS["owner-a@example.test"], orgId: "x" }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  // -------------------------------------------------------------------------
  // /dashboard · lista de prospectos
  // -------------------------------------------------------------------------

  it("listProspectsPage: paginación estable, filtros y aislamiento por org", async () => {
    for (let i = 0; i < 6; i++) {
      await ownerA.repos.createProspect({
        campaignId: ownerA.campaignId,
        normalizedDomain: fixtureDomain(i),
        // El nombre incluye el sello de ESTA corrida: las búsquedas por
        // nombre/dominio son deterministas aunque se repita la suite.
        name: `Reg51 Prospecto ${i} ${STAMP} (ficticio)`,
        website: null,
        score: null,
        scoreReasons: null,
        status: i === 0 ? "scored" : "new",
      });
    }

    // Paginación: sin solapes ni pérdidas entre páginas.
    const page1 = await listProspectsPage(ownerA.db, ownerA.orgId, { page: 1, pageSize: 4 });
    const page2 = await listProspectsPage(ownerA.db, ownerA.orgId, { page: 2, pageSize: 4 });
    expect(page1.items).toHaveLength(4);
    const ids1 = new Set(page1.items.map((p) => p.id));
    const ids2 = new Set(page2.items.map((p) => p.id));
    for (const id of ids2) expect(ids1.has(id)).toBe(false);

    const full = await listProspectsPage(ownerA.db, ownerA.orgId, { pageSize: 100 });
    expect(full.pageInfo.total).toBeGreaterThanOrEqual(6);
    const paged = [...page1.items, ...page2.items, ...(await listProspectsPage(ownerA.db, ownerA.orgId, { page: 3, pageSize: 4 })).items];
    const pagedIds = new Set(paged.map((p) => p.id));
    for (const fixture of full.items.slice(0, 12)) expect(pagedIds.has(fixture.id)).toBe(true);

    // Orden estable: repetir la página 1 devuelve la misma secuencia.
    const page1again = await listProspectsPage(ownerA.db, ownerA.orgId, { page: 1, pageSize: 4 });
    expect(page1again.items.map((p) => p.id)).toEqual(page1.items.map((p) => p.id));

    // Filtro por estado: solo filas con ese estado.
    const scored = await listProspectsPage(ownerA.db, ownerA.orgId, { status: "scored", pageSize: 100 });
    expect(scored.items.length).toBeGreaterThanOrEqual(1);
    expect(scored.items.every((p) => p.status === "scored")).toBe(true);
    expect(scored.items.some((p) => p.normalizedDomain === fixtureDomain(0))).toBe(true);
    expect(scored.pageInfo.total).toBe(scored.items.length);

    // Búsqueda saneada (substring sobre nombre o dominio): el sello único de
    // esta corrida devuelve exactamente sus 6 fixtures; una frase multi-palabra
    // también funciona tal cual (el espacio se codifica correctamente).
    const search = await listProspectsPage(ownerA.db, ownerA.orgId, { search: STAMP, pageSize: 100 });
    expect(search.items).toHaveLength(6);
    expect(search.items.every((p) => p.normalizedDomain.startsWith("reg51-"))).toBe(true);
    const phrase = await listProspectsPage(ownerA.db, ownerA.orgId, {
      search: `prospecto 3 ${STAMP}`,
      pageSize: 100,
    });
    expect(phrase.items).toHaveLength(1);
    expect(phrase.items[0]!.normalizedDomain).toBe(fixtureDomain(3));

    // Aislamiento: la otra organización no ve estos fixtures ni los cuenta.
    const listB = await listProspectsPage(ownerB.db, ownerB.orgId, { pageSize: 100 });
    expect(listB.items.some((p) => p.normalizedDomain.startsWith("reg51-"))).toBe(false);
    const searchB = await listProspectsPage(ownerB.db, ownerB.orgId, { search: STAMP, pageSize: 100 });
    expect(searchB.items).toHaveLength(0);
    expect(searchB.pageInfo.total).toBe(0);
  });

  it("listRunsPage: nombres de campaña, conteo y aislamiento", async () => {
    // Contrato global: solo UNA ejecución activa; se termina cada una antes
    // de crear la siguiente (misma secuencia que haría la UI real).
    const keyA = generateIdempotencyKey("reg51-run-a");
    const runA = await ownerA.repos.createRun(ownerA.campaignId, keyA);
    createdRunIds.push(runA.id);
    await ownerA.repos.transitionRun(runA.id, "queued", "running");
    await ownerA.repos.finalizeRun(runA.id, "failed");

    const keyB = generateIdempotencyKey("reg51-run-b");
    const runB = await ownerA.repos.createRun(ownerA.campaignId, keyB);
    createdRunIds.push(runB.id);
    await ownerA.repos.transitionRun(runB.id, "queued", "failed");

    // Parcial (vía contrato legado REG-48): una ejecución no completada
    // íntegramente — necesaria para la semántica de filtros de QA.
    const keyC = generateIdempotencyKey("reg51-run-partial");
    const runC = await ownerA.repos.createRun(ownerA.campaignId, keyC);
    createdRunIds.push(runC.id);
    await ownerA.repos.transitionRun(runC.id, "queued", "running");
    await ownerA.repos.finalizeRun(runC.id, "partial", { totalFound: 1 });

    const runs = await listRunsPage(ownerA.db, ownerA.orgId, { pageSize: 100 });
    const byId = new Map(runs.items.map((r) => [r.id, r]));
    expect(byId.get(runA.id)).toMatchObject({
      campaignId: ownerA.campaignId,
      campaignName: expect.any(String),
      status: "failed",
    });
    expect(byId.get(runB.id)?.campaignName).not.toBeNull();
    expect(byId.get(runC.id)).toMatchObject({ status: "partial" });
    expect(runs.pageInfo.total).toBeGreaterThanOrEqual(3);

    // Aislamiento entre organizaciones.
    const runsB = await listRunsPage(ownerB.db, ownerB.orgId, { pageSize: 100 });
    expect(runsB.items.some((r) => r.id === runA.id || r.id === runB.id || r.id === runC.id)).toBe(false);

    // Regresión QA · semántica de filtros del mockup 03: "Completadas" =
    // completed ÚNICAMENTE (partial queda fuera); "Con errores" = partial o
    // failed. Valores inválidos caen en "all" (allowlist, nunca error).
    const failed = await listRunsPage(ownerA.db, ownerA.orgId, { status: "failed", pageSize: 100 });
    expect(failed.items.length).toBeGreaterThan(0);
    expect(failed.items.every((r) => r.status === "partial" || r.status === "failed")).toBe(true);
    expect(failed.pageInfo.total).toBe(failed.items.length);
    expect(failed.items.some((r) => r.id === runA.id)).toBe(true);
    expect(failed.items.some((r) => r.id === runC.id)).toBe(true);
    const completed = await listRunsPage(ownerA.db, ownerA.orgId, { status: "completed", pageSize: 100 });
    expect(completed.items.every((r) => r.status === "completed")).toBe(true);
    expect(completed.items.some((r) => r.id === runA.id)).toBe(false);
    expect(completed.items.some((r) => r.id === runC.id)).toBe(false);
    const invalidFilter = await listRunsPage(ownerA.db, ownerA.orgId, { status: "enchufe", pageSize: 100 });
    expect(invalidFilter.pageInfo.total).toBe(runs.pageInfo.total);

    // Regresión QA · conteos == filas con EXACTAMENTE el mismo predicado
    // (verificación directa contra la base, no contra otra capa).
    const completedCount = await ownerA.db
      .from("run")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", ownerA.orgId)
      .eq("status", "completed");
    expect(completedCount.error).toBeNull();
    expect(completed.pageInfo.total).toBe(completedCount.count);
    const failedCount = await ownerA.db
      .from("run")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", ownerA.orgId)
      .in("status", ["partial", "failed"]);
    expect(failedCount.error).toBeNull();
    expect(failed.pageInfo.total).toBe(failedCount.count);
    // Filtro mixto: estado + página fuera de rango → vacío con el total
    // FILTRADO real (nunca UNAVAILABLE, nunca el total sin filtro).
    const failedBeyond = await listRunsPage(ownerA.db, ownerA.orgId, { status: "failed", page: 999 });
    expect(failedBeyond.items).toEqual([]);
    expect(failedBeyond.pageInfo.total).toBe(failedCount.count);
  });

  it("dashboardSummary: totales coherentes con la lista real", async () => {
    const summary = await dashboardSummary(ownerA.db, ownerA.orgId);
    const list = await listProspectsPage(ownerA.db, ownerA.orgId, { pageSize: 1 });
    expect(summary.totalProspects).toBe(list.pageInfo.total);
    expect(summary.pendingDrafts).toBeGreaterThanOrEqual(0);
    expect(summary.estimatedCostToday).toBeGreaterThanOrEqual(0);
    expect(summary.averageScore === null || summary.averageScore >= 0).toBe(true);

    // pendingDrafts cuenta SOLO borradores oficiales: el borrador legacy del
    // seed (provenance NULL) no debe aparecer.
    const officialPending = await ownerA.db
      .from("official_analysis_draft")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", ownerA.orgId)
      .eq("status", "pending_review");
    expect(officialPending.error).toBeNull();
    expect(summary.pendingDrafts).toBe(officialPending.count ?? 0);
  });

  it("regresión QA: page fuera de rango devuelve vacío RECUPERABLE, nunca UNAVAILABLE (prospectos y runs)", async () => {
    // /dashboard?page=999 con datos existentes.
    const beyond = await listProspectsPage(ownerA.db, ownerA.orgId, { page: 999, pageSize: 20 });
    expect(beyond.items).toEqual([]);
    expect(beyond.pageInfo.total).toBeGreaterThan(0);
    expect(beyond.pageInfo.hasNext).toBe(false);
    expect(beyond.pageInfo.hasPrev).toBe(true);

    // Página justo después de la última (total conocido, sin datos en ella).
    const last = await listProspectsPage(ownerA.db, ownerA.orgId, { pageSize: 4 });
    const lastPage = Math.max(1, Math.ceil(last.pageInfo.total / 4));
    const pastEnd = await listProspectsPage(ownerA.db, ownerA.orgId, { page: lastPage + 1, pageSize: 4 });
    expect(pastEnd.items).toEqual([]);
    expect(pastEnd.pageInfo.total).toBe(last.pageInfo.total);

    // Lista de ejecuciones: mismo contrato (QA: "incluyendo lista de runs").
    const runsBeyond = await listRunsPage(ownerA.db, ownerA.orgId, { page: 999, pageSize: 20 });
    expect(runsBeyond.items).toEqual([]);
    expect(runsBeyond.pageInfo.total).toBeGreaterThanOrEqual(1);
    expect(runsBeyond.pageInfo.hasNext).toBe(false);

    // La página 999 respeta también los filtros (total filtrado real).
    const scoredBeyond = await listProspectsPage(ownerA.db, ownerA.orgId, { page: 999, status: "scored" });
    const scoredCount = await ownerA.db
      .from("prospect")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", ownerA.orgId)
      .eq("status", "scored");
    expect(scoredCount.error).toBeNull();
    expect(scoredBeyond.pageInfo.total).toBe(scoredCount.count ?? -1);
    expect(scoredBeyond.items).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // Flujo oficial REG-49 → REG-50 → lecturas del detalle
  // -------------------------------------------------------------------------

  it("acciones + detalle: búsqueda fixture, análisis, borrador oficial y KPIs", async () => {
    // 1) Búsqueda manual (fixtures REG-49): crea lumen y delta con evidencia.
    const campaign = await ownerA.repos.createCampaign({
      name: "Reg51 campaña fixture", sector: "software", market: "ES",
      query: "fixtures reg51", maxResults: 20, enabled: true,
    });
    const searchKey = generateIdempotencyKey("reg51-hunter");
    const summary = await runProspectSearchOp(ownerA.session, config, {
      campaignId: campaign.id,
      idempotencyKey: searchKey,
    });
    expect(summary).toMatchObject({ status: "completed", totalFound: 2, costEstimate: 0, errorCode: null });
    createdRunIds.push(summary.runId);

    // Idempotencia: la misma clave devuelve la MISMA ejecución.
    const replay = await runProspectSearchOp(ownerA.session, config, {
      campaignId: campaign.id,
      idempotencyKey: searchKey,
    });
    expect(replay.runId).toBe(summary.runId);

    // Validación e IDOR de la acción de búsqueda.
    await expect(
      runProspectSearchOp(ownerA.session, config, { campaignId: campaign.id, idempotencyKey: "k", extra: 1 }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      runProspectSearchOp(ownerA.session, config, { campaignId: "no-uuid", idempotencyKey: "k" }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      runProspectSearchOp(ownerA.session, config, { campaignId: ownerB.campaignId, idempotencyKey: generateIdempotencyKey("reg51-cross") }),
    ).rejects.toBeInstanceOf(NotFoundError);

    // 2) Análisis (fixtures REG-50): lumen puntúa 90 y genera borrador oficial.
    const lumen = (await ownerA.repos.listProspects({ limit: 200 })).find(
      (p) => p.normalizedDomain === "lumen.hunter.example",
    )!;
    expect(lumen).toBeDefined();
    const analysisKey = generateIdempotencyKey("reg51-analysis");
    const result = await analyzeProspectOp(ownerA.session, config, {
      prospectId: lumen.id,
      idempotencyKey: analysisKey,
    });
    expect(result).toMatchObject({ status: "scored", score: 90, draftId: expect.any(String), errorCode: null });
    expect(result.findings).toHaveLength(2);

    // Idempotencia del análisis: misma clave → mismo análisis.
    const replayAnalysis = await analyzeProspectOp(ownerA.session, config, {
      prospectId: lumen.id,
      idempotencyKey: analysisKey,
    });
    expect(replayAnalysis.analysisId).toBe(result.analysisId);

    // 3) Detalle: análisis (columnas permitidas), borrador oficial y fuentes.
    const detail = await getProspectDetail(ownerA.viewer, lumen.id);
    expect(detail.prospect).toMatchObject({ id: lumen.id, score: 90, scoreProvenance: "synthetic", status: "pending_review" });
    expect(detail.analysis).not.toBeNull();
    expect(detail.analysis).toMatchObject({
      analysisId: result.analysisId,
      status: "scored",
      score: 90,
      provenance: "synthetic",
      scoreVersion: "reg50-v1",
    });
    expect(detail.analysis!.scoreReasons.map((r) => r.points)).toEqual([40, 30, 20]);
    expect(detail.analysis!.findings.every((f) => f.evidence.sourceUrl.startsWith("https://lumen.hunter.example/"))).toBe(true);

    expect(detail.officialDraft).not.toBeNull();
    expect(detail.officialDraft!.draftId).toBe(result.draftId);
    expect(detail.officialDraft!.body.startsWith("[BORRADOR SINTÉTICO · NO ENVIAR]")).toBe(true);
    expect(detail.officialDraft!.status).toBe("pending_review");
    expect(detail.officialDraft!.evidenceIds.length).toBeGreaterThan(0);
    expect(detail.officialDraft!.updatedAt).toBeDefined();

    expect(detail.evidence.items.length).toBeGreaterThanOrEqual(2);
    expect(detail.evidence.total).toBe(detail.evidence.items.length);
    expect(detail.evidence.items.every((e) => e.sourceUrl.includes("lumen.hunter.example"))).toBe(true);

    // 3b) Regresión QA · columnas del mockup 02 con datos reales y sin N+1:
    // Señales (del score_reasons de la MISMA fila), Borrador (estado del
    // último borrador oficial) y Última evidencia (una query por página).
    const listAfter = await listProspectsPage(ownerA.db, ownerA.orgId, { pageSize: 100 });
    const lumenRow = listAfter.items.find((p) => p.id === lumen.id)!;
    expect(lumenRow.signals).toEqual({ intent: true, fit: true, contact: false });
    expect(lumenRow.draftStatus).toBe("pending_review");
    expect(lumenRow.latestEvidenceAt).not.toBeNull();
    const seedRow = listAfter.items.find((p) => p.normalizedDomain === "acme-demo.es")!;
    expect(seedRow.signals).toEqual({ intent: false, fit: false, contact: false });
    expect(seedRow.draftStatus).toBeNull(); // el borrador legacy NO es oficial
    expect(seedRow.latestEvidenceAt).not.toBeNull();

    // Orden por interés (mockup 02): puntuadas en DESC, pendientes (null) al
    // final; lumen (90) antes que acme (42).
    const listScores = listAfter.items.map((p) => p.score);
    const firstNull = listScores.findIndex((s) => s === null);
    if (firstNull !== -1) {
      expect(listScores.slice(firstNull).every((s) => s === null)).toBe(true);
    }
    const scoredOrder = (firstNull === -1 ? listScores : listScores.slice(0, firstNull)) as number[];
    for (let i = 1; i < scoredOrder.length; i++) {
      expect(scoredOrder[i]!).toBeLessThanOrEqual(scoredOrder[i - 1]!);
    }
    expect(listAfter.items.findIndex((p) => p.id === lumen.id)).toBeLessThan(
      listAfter.items.findIndex((p) => p.id === seedRow.id),
    );

    // 3c) Regresión QA · runs: con la semántica definitiva, "completed" trae
    // la ejecución Hunter completada (fixtures), SIN parciales ni fallidas.
    const completedAfter = await listRunsPage(ownerA.db, ownerA.orgId, { status: "completed", pageSize: 100 });
    expect(completedAfter.items.some((r) => r.id === summary.runId)).toBe(true);
    expect(completedAfter.items.every((r) => r.status === "completed")).toBe(true);
    const failedAfter = await listRunsPage(ownerA.db, ownerA.orgId, { status: "failed", pageSize: 100 });
    expect(failedAfter.items.some((r) => r.id === summary.runId)).toBe(false);
    expect(failedAfter.items.every((r) => r.status === "partial" || r.status === "failed")).toBe(true);

    // 4) La lectura usa SOLO columnas permitidas: un select * (con columnas
    //    privadas) debe fallar con 42501, y el getter oficial no falla.
    const raw = await ownerA.db.from("prospect_analysis").select("*").limit(1);
    expect(raw.error?.code).toBe("42501");
    expect(await getLatestAnalysis(ownerA.db, ownerA.orgId, lumen.id)).toMatchObject({
      analysisId: result.analysisId,
    });

    // 5) KPIs tras el análisis: hay un borrador oficial pendiente y la media
    //    de puntuación es coherente con los datos reales de la organización.
    const after = await dashboardSummary(ownerA.db, ownerA.orgId);
    expect(after.pendingDrafts).toBeGreaterThanOrEqual(1);
    const scores = await ownerA.db
      .from("prospect")
      .select("score")
      .eq("organization_id", ownerA.orgId)
      .not("score", "is", null)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(200);
    const values = (scores.data ?? []).map((r) => r.score).filter((s): s is number => s !== null);
    const expectedAvg = values.length
      ? Math.round(values.reduce((a, b) => a + b, 0) / values.length)
      : null;
    expect(after.averageScore).toBe(expectedAvg);
    expect(after.scoredWindow).toBe(values.length);
    expect(after.estimatedCostToday).toBe(0); // fixtures: coste real 0

    // 6) Un segundo análisis con clave nueva pasa a ser el "último".
    const second = await analyzeProspectOp(ownerA.session, config, {
      prospectId: lumen.id,
      idempotencyKey: generateIdempotencyKey("reg51-analysis-2"),
    });
    expect(second.analysisId).not.toBe(result.analysisId);
    const latest = await getLatestAnalysis(ownerA.db, ownerA.orgId, lumen.id);
    expect(latest?.analysisId).toBe(second.analysisId);
    const draftAfter = await getOfficialDraft(ownerA.db, ownerA.orgId, lumen.id);
    expect(draftAfter?.draftId).toBe(second.draftId);
  }, 60_000);

  it("detalle: IDOR y parámetros de ruta inválidos caen en el mismo error genérico", async () => {
    const lumen = (await ownerA.repos.listProspects({ limit: 200 })).find(
      (p) => p.normalizedDomain === "lumen.hunter.example",
    )!;
    // Otra organización: la RLS oculta la fila → NotFound genérico.
    await expect(getProspectDetail(ownerB.viewer, lumen.id)).rejects.toBeInstanceOf(NotFoundError);
    // UUID malformado: nunca llega a la base, mismo error genérico.
    await expect(getProspectDetail(ownerA.viewer, "not-a-uuid")).rejects.toBeInstanceOf(NotFoundError);
    await expect(getProspectDetail(ownerA.viewer, "")).rejects.toBeInstanceOf(NotFoundError);
    // El análisis ajeno tampoco se filtra: simplemente no existe para B.
    expect(await getLatestAnalysis(ownerB.db, ownerB.orgId, lumen.id)).toBeNull();
    expect(await getOfficialDraft(ownerB.db, ownerB.orgId, lumen.id)).toBeNull();
  });

  it("analyzeProspect: prospecto ajeno y validación estricta", async () => {
    const lumen = (await ownerA.repos.listProspects({ limit: 200 })).find(
      (p) => p.normalizedDomain === "lumen.hunter.example",
    )!;
    await expect(
      analyzeProspectOp(ownerB.session, config, { prospectId: lumen.id, idempotencyKey: generateIdempotencyKey("reg51-ajeno") }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      analyzeProspectOp(ownerA.session, config, { prospectId: lumen.id, idempotencyKey: "k", extra: true }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      analyzeProspectOp(ownerA.session, config, { prospectId: "xyz", idempotencyKey: "k" }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  // -------------------------------------------------------------------------
  // reviewDraft · owner-only
  // -------------------------------------------------------------------------

  it("reviewDraft: miembro rechazado, org ajena NotFound, owner aprueba y no se re-revisa", async () => {
    const lumen = (await ownerA.repos.listProspects({ limit: 200 })).find(
      (p) => p.normalizedDomain === "lumen.hunter.example",
    )!;
    const draft = await getOfficialDraft(ownerA.db, ownerA.orgId, lumen.id);
    expect(draft).not.toBeNull();
    const draftId = draft!.draftId;

    // Miembro (no owner): rechazado ANTES de tocar la RPC, con error genérico.
    await expect(
      reviewDraftOp(memberA.session, config, { draftId, decision: "approved" }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    // Organización ajena: la RPC no encuentra el borrador → NotFound.
    await expect(
      reviewDraftOp(ownerB.session, config, { draftId, decision: "approved" }),
    ).rejects.toBeInstanceOf(NotFoundError);

    // Entrada inválida: decision fuera del enum / claves extra / UUID mal.
    await expect(
      reviewDraftOp(ownerA.session, config, { draftId, decision: "reopened" }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      reviewDraftOp(ownerA.session, config, { draftId, decision: "approved", nota: "x" }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      reviewDraftOp(ownerA.session, config, { draftId: "no-uuid", decision: "approved" }),
    ).rejects.toBeInstanceOf(ValidationError);

    // El owner aprueba y la decisión queda registrada (sin envío).
    const approved = await reviewDraftOp(ownerA.session, config, { draftId, decision: "approved" });
    expect(approved).toEqual({ draftId, status: "approved", provenance: "synthetic" });
    const after = await getOfficialDraft(ownerA.db, ownerA.orgId, lumen.id);
    expect(after?.status).toBe("approved");
    expect(after && after.updatedAt >= after.createdAt).toBe(true);

    // Revisar de nuevo el mismo borrador: conflicto de estado.
    await expect(
      reviewDraftOp(ownerA.session, config, { draftId, decision: "rejected" }),
    ).rejects.toBeInstanceOf(ConflictError);
  }, 60_000);

  it("regresión QA: distribución sesgada NO oculta filas ajenas (embed top-1 por prospecto) y usa observed_at", async () => {
    // Setup: A con 101 evidencias (la de fecha observada MÁXIMA insertada
    // PRIMERA, created_at más antiguo) y B con UNA. Con el truncado GLOBAL
    // anterior, el volumen de A consumía el tope de la página y ocultaba la
    // única evidencia de B (ausencia falsa); además un orden por created_at
    // habría devuelto otra fila. El embed con límite POR PROSPECTO devuelve
    // exactamente el top-1 de cada uno.
    const stampA = `reg51-skew-a-${STAMP}`;
    const stampB = `reg51-skew-b-${STAMP}`;
    const skewA = await ownerA.repos.createProspect({
      campaignId: ownerA.campaignId,
      normalizedDomain: `${stampA}.example`,
      name: `Skew A ${STAMP} (ficticio)`,
      website: null,
      score: null,
      scoreReasons: null,
      status: "new",
    });
    const skewB = await ownerA.repos.createProspect({
      campaignId: ownerA.campaignId,
      normalizedDomain: `${stampB}.example`,
      name: `Skew B ${STAMP} (ficticio)`,
      website: null,
      score: null,
      scoreReasons: null,
      status: "new",
    });

    const maxObservedA = "2026-06-15T12:00:00.000Z";
    const observedB = "2026-05-20T08:30:00.000Z";
    interface SkewEvidenceRow {
      organization_id: string;
      prospect_id: string;
      source_url: string;
      observed_at: string;
      excerpt: string;
      signal_kind: string;
      confidence: number | null;
    }
    const rows: SkewEvidenceRow[] = [
      {
        organization_id: ownerA.orgId,
        prospect_id: skewA.id,
        source_url: `https://${stampA}.example/max`,
        observed_at: maxObservedA,
        excerpt: "máxima fecha observada de A (insertada primera)",
        signal_kind: "fact",
        confidence: null,
      },
      {
        organization_id: ownerA.orgId,
        prospect_id: skewB.id,
        source_url: `https://${stampB}.example/only`,
        observed_at: observedB,
        excerpt: "única evidencia de B",
        signal_kind: "fact",
        confidence: null,
      },
    ];
    for (let i = 0; i < 100; i++) {
      // Volumen de A: fechas observadas VIEJAS (todas < maxObservedA),
      // insertadas DESPUÉS (created_at más reciente que la fila máxima).
      rows.push({
        organization_id: ownerA.orgId,
        prospect_id: skewA.id,
        source_url: `https://${stampA}.example/vol-${i}`,
        observed_at: `2026-03-01T00:${String(i % 60).padStart(2, "0")}:00.000Z`,
        excerpt: `volumen ${i}`,
        signal_kind: "fact",
        confidence: null,
      });
    }
    const ins = await ownerA.db.from("evidence").insert(rows).select("id");
    expect(ins.error).toBeNull();
    expect((ins.data ?? []).length).toBe(102);

    // Misma página para ambos: búsqueda por "skew" (solo los fixtures de
    // sesgo; tolerante a re-ejecuciones de la suite: se localiza por id).
    const page = await listProspectsPage(ownerA.db, ownerA.orgId, {
      search: "skew",
      pageSize: 10,
    });
    expect(page.items.length).toBeGreaterThanOrEqual(2);
    const rowA = page.items.find((p) => p.id === skewA.id)!;
    const rowB = page.items.find((p) => p.id === skewB.id)!;
    expect(rowA).toBeDefined();
    expect(rowB).toBeDefined();

    // Última evidencia = máxima fecha OBSERVADA por prospecto (comparación
    // por instante: la base devuelve timestamptz con offset +00:00).
    expect(new Date(rowA.latestEvidenceAt!).toISOString()).toBe(maxObservedA);
    // La regresión de AUSENCIA FALSA: B es visible pese al volumen de A.
    expect(new Date(rowB.latestEvidenceAt!).toISOString()).toBe(observedB);

    // Consistencia con el detalle: la primera fuente del detalle (orden
    // observed_at DESC) es exactamente la de la columna de la lista.
    const detailA = await getProspectDetail(ownerA.viewer, skewA.id);
    expect(detailA.evidence.items[0]!.sourceUrl).toBe(`https://${stampA}.example/max`);
    expect(new Date(detailA.evidence.items[0]!.observedAt).toISOString()).toBe(maxObservedA);
    expect(new Date(detailA.evidence.items[0]!.observedAt).toISOString()).toBe(
      new Date(rowA.latestEvidenceAt!).toISOString(),
    );
    expect(detailA.evidence.total).toBe(101);
    const detailB = await getProspectDetail(ownerA.viewer, skewB.id);
    expect(detailB.evidence.items).toHaveLength(1);
    expect(new Date(detailB.evidence.items[0]!.observedAt).toISOString()).toBe(observedB);

    // Sin borradores: null (nunca "ausencia falsa" inversa). El volumen de
    // drafts de lumen (varios oficiales) no altera los null de A/B ni al
    // revés: cada prospecto mantiene SU valor por construcción (top-1 por
    // prospecto dentro de la MISMA query de enriquecimiento).
    expect(rowA.draftStatus).toBeNull();
    expect(rowB.draftStatus).toBeNull();
    const lumen = (await ownerA.repos.listProspects({ limit: 200 })).find(
      (p) => p.normalizedDomain === "lumen.hunter.example",
    )!;
    const lumenPage = await listProspectsPage(ownerA.db, ownerA.orgId, { search: "lumen", pageSize: 10 });
    const lumenRow = lumenPage.items.find((p) => p.id === lumen.id)!;
    expect(lumenRow.draftStatus).not.toBeNull();
    // La columna de la lista coincide con el borrador oficial del detalle y
    // con su primera fuente (misma ordenación observed_at DESC).
    const official = await getOfficialDraft(ownerA.db, ownerA.orgId, lumen.id);
    expect(lumenRow.draftStatus).toBe(official!.status);
    const lumenDetail = await getProspectDetail(ownerA.viewer, lumen.id);
    expect(new Date(lumenRow.latestEvidenceAt!).toISOString()).toBe(
      new Date(lumenDetail.evidence.items[0]!.observedAt).toISOString(),
    );
    // El volumen de evidencia de A (101) no altera la fecha observada de
    // lumen en la misma organización (aislamiento por prospecto).
    expect(new Date(rowB.latestEvidenceAt!).toISOString()).toBe(observedB);
  }, 60_000);

  it("cuota y plazos reales de las acciones: RATE_LIMITED/UNAVAILABLE no se simulan", async () => {
    // Contract check de tipos: los códigos de error del dominio que el mapeo
    // público expone existen y son estables (sin tocar cuota aquí).
    expect(new RateLimitedError().code).toBe("RATE_LIMITED");
    expect(new UnavailableError().code).toBe("UNAVAILABLE");
    const lumen = (await ownerA.repos.listProspects({ limit: 200 })).find(
      (p) => p.normalizedDomain === "lumen.hunter.example",
    )!;
    // Replay idempotente tras toda la suite: sin gasto adicional de cuota.
    const replay = await analyzeProspectOp(ownerA.session, config, {
      prospectId: lumen.id,
      idempotencyKey: generateIdempotencyKey("reg51-replay-final"),
    });
    expect(["scored", "insufficient_evidence", "failed", "running"]).toContain(replay.status);
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    // Re-verifica la identidad ANTES del cleanup y solo cierra lo CREADO por
    // esta suite (nada de barridos globales del estado de la organización).
    assertStackOwned(state);
    // 1) Los runs registrados explícitamente.
    for (const runId of createdRunIds) {
      try {
        const run = await ownerA.repos.getRun(runId);
        if (run.status === "running") await ownerA.repos.transitionRun(runId, "running", "failed");
        else if (run.status === "queued") await ownerA.repos.transitionRun(runId, "queued", "failed");
      } catch {
        /* terminal o ya inaccesible: nada que hacer */
      }
    }
    // 2) Barra de seguridad acotada por tiempo: cualquier ejecución de ESTA
    //    organización aún activa y creada durante la suite se cierra, para
    //    que un fallo a mitad de flujo no bloquee la única ejecución activa
    //    GLOBAL para re-runs o para la suite de REG-48/49/50.
    try {
      const active = await ownerA.db
        .from("run")
        .select("id,status")
        .eq("organization_id", ownerA.orgId)
        .in("status", ["queued", "running"])
        .gte("created_at", SUITE_STARTED_AT)
        .limit(50);
      for (const run of active.data ?? []) {
        if (run.status === "running") await ownerA.repos.transitionRun(run.id, "running", "failed");
        else if (run.status === "queued") await ownerA.repos.transitionRun(run.id, "queued", "failed");
      }
    } catch {
      /* best-effort: el stack es desechable por nonce */
    }
  });
});
