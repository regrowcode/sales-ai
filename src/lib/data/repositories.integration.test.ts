/**
 * Tests de integración contra el stack local REAL de Amplify Gen 3
 * (PostgreSQL + auth + Data API, sin mocks).
 *
 * Prerrequisito: `pnpm db:setup` (migraciones + usuarios efímeros + seed).
 * Si falta, estos tests FALLAN con un mensaje claro; no se simula éxito.
 *
 * No se imprimen credenciales ni contenido crudo: solo marcadores sintéticos.
 */

import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Run } from "@/lib/domain/types";
import { ConflictError, DomainError, ForbiddenError, NotFoundError, RateLimitedError } from "@/lib/data/errors";
import { ValidationError } from "@/lib/domain/validation";
import {
  createAnonDataClient,
  createUserDataClient,
  type DataClient,
} from "@/lib/data/client";
import { Repositories } from "@/lib/data/repositories";
import { assertStackOwned, loadOwnedStack, ownedStackContainer } from "@/lib/data/stack-check";
import {
  listMemberships,
  resolveOrganization,
  signInWithPassword,
} from "@/lib/auth/session";
import { generateIdempotencyKey } from "@/lib/domain/idempotency";
import { runProspectSearch } from "@/lib/hunter/run-prospect-search";
import { FakeSearchProvider, TransientSearchError } from "@/lib/hunter/search-provider";
import { signHunterRequest } from "@/lib/data/hunter-authority";
import { createProspectAnalysis } from "@/lib/analysis/analyze-prospect";
import { FakeDraftProvider, FakeResearchProvider } from "@/lib/analysis/providers";
import { draftText, findingsFor, groundedFacts, scoreFacts, type AnalysisResult } from "@/lib/analysis/rules";

// --- Configuración del stack (propiedad del harness; identidad verificable) --
// `loadOwnedStack()` descubre el estado propio (`stack-<nonce>.json`), ejecuta
// la MISMA comprobación viva del harness (checkout canónico, nonce, proyecto,
// contenedor, volumen y endpoint) ANTES del login, y FALLA CERRADO si no es
// propio. Sin override por env.
const { config, state } = loadOwnedStack();

// --- Credenciales efímeras (generadas por db:setup, gitignored) ------------
// Por ejecución: `test-users-<nonce>.json` (nunca se sobrescriben las previas).
function loadPasswords(nonce: string): Record<string, string> {
  const path = join(process.cwd(), ".secrets", `test-users-${nonce}.json`);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("No se encontró .secrets/test-users-<nonce>.json. Ejecuta: pnpm db:setup");
  }
}
const PASSWORDS = loadPasswords(state.nonce);

function passwordOf(email: string): string {
  const p = PASSWORDS[email];
  if (!p) throw new Error(`sin credencial efímera para el usuario ${email}`);
  return p;
}

interface UserContext {
  email: string;
  token: string;
  userId: string;
  db: DataClient;
  orgId: string;
  campaignId: string;
  repos: Repositories;
}

// IDs de ejecuciones creadas durante ESTA prueba, para limpiar SOLO lo propio
// en afterAll (nunca se barre el estado de la organización).
const createdRunIds = new Map<string, UserContext>();

async function signIn(email: string): Promise<{ token: string; userId: string }> {
  const s = await signInWithPassword(config, email, passwordOf(email));
  return { token: s.token, userId: s.userId };
}

async function setupUser(email: string): Promise<UserContext> {
  const { token, userId } = await signIn(email);
  const db = createUserDataClient(config, token);
  const { organizationId } = await resolveOrganization(db, userId);
  const repos = new Repositories(db, organizationId, userId);
  const campaigns = await repos.listCampaigns({ limit: 1 });
  if (campaigns.length === 0) {
    throw new Error("setup incompleto (sin campañas). Ejecuta: pnpm db:setup");
  }
  const ctx: UserContext = {
    email,
    token,
    userId,
    db,
    orgId: organizationId,
    campaignId: campaigns[0].id,
    repos,
  };
  // Registra cada ejecución creada por esta prueba para acotar la limpieza.
  const origCreateRun = repos.createRun.bind(repos);
  repos.createRun = async (campaignId: string, idempotencyKey: string): Promise<Run> => {
    const run = await origCreateRun(campaignId, idempotencyKey);
    createdRunIds.set(run.id, ctx);
    return run;
  };
  return ctx;
}

/** Simula una interrupción de red: falla las primeras N peticiones. */
function flakyFetch(failures: number): typeof fetch {
  let remaining = failures;
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    if (remaining > 0) {
      remaining -= 1;
      throw new TypeError("network interrupted (simulated)");
    }
    return globalThis.fetch(input, init);
  };
}

/** Espera acotada (timeout ESTRICTO) a que cond() sea verdadera; false al vencer. */
async function until(cond: () => boolean, timeoutMs: number, stepMs = 200): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cond()) return true;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return cond();
}

/** true si p se resuelve (cumple O rechaza) antes del timeout estricto. */
function settlesWithin(p: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), timeoutMs);
    const settled = () => {
      clearTimeout(t);
      resolve(true);
    };
    p.then(settled, settled);
  });
}

const psqlArgs = (container: string) => [
  "exec", "-i", container, "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-U", "amplify_admin", "-d", "amplify",
];

function installAnalysisKey(): string {
  const key = randomBytes(32).toString("hex");
  execFileSync("docker", psqlArgs(ownedStackContainer(state)), {
    input: `CREATE TEMP TABLE ephemeral_analysis_key (key bytea);
COPY ephemeral_analysis_key FROM STDIN;
\\\\x${key}
\\.
INSERT INTO hunter_private.authority (mac_key) SELECT key FROM ephemeral_analysis_key
ON CONFLICT (singleton) DO UPDATE SET mac_key = excluded.mac_key;
`,
    stdio: ["pipe", "ignore", "ignore"], timeout: 5_000,
  });
  return key;
}

type AnalysisLock = "advisory" | "evidence-read" | "draft-write";

async function withAnalysisLock<T>(mode: AnalysisLock, task: (holderPid: number) => Promise<T>): Promise<T> {
  const session = spawn("docker", psqlArgs(ownedStackContainer(state)), { stdio: ["pipe", "pipe", "ignore"] });
  const seen = Promise.withResolvers<number>();
  let output = "";
  session.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    output += chunk;
    const pid = /REG50_LOCK_HELD=(\d+)\n/u.exec(output)?.[1];
    if (pid) seen.resolve(Number(pid));
  });
  session.on("error", seen.reject);
  session.stdin.on("error", seen.reject);
  const stopped = new Promise<void>((resolve) => session.once("close", () => {
    seen.reject(new Error("sesión de bloqueo cerrada"));
    resolve();
  }));
  const sql = {
    advisory: "SELECT pg_advisory_xact_lock(490049, 1);",
    "evidence-read": "LOCK TABLE public.evidence IN ACCESS EXCLUSIVE MODE;",
    "draft-write": "LOCK TABLE public.draft IN SHARE MODE;",
  }[mode];
  try {
    session.stdin.write(`SET idle_in_transaction_session_timeout = '10s'; SET lock_timeout = '3s'; BEGIN;
${sql}
SELECT 'REG50_LOCK_HELD=' || pg_backend_pid();\n`);
    if (!await settlesWithin(seen.promise, 4_000)) throw new Error("bloqueo de prueba no adquirido a tiempo");
    return await task(await seen.promise);
  } finally {
    session.stdin.end("ROLLBACK;\n");
    if (!await settlesWithin(stopped, 2_000)) session.kill("SIGKILL");
  }
}

interface SqlDeadlineTrace {
  code: string;
  phase: "advisory" | "evidence-read" | "draft-write" | "deadline" | "other";
  startRelativeMs: number;
  endRelativeMs: number;
  leaseRelativeMs: number | null;
  held: boolean;
}

/** Execute the signed RPC with the DB clock and capture only sanitized
 * diagnostics. The outer psql connection and HTTP transport are not timed. */
function traceSqlDeadline(user: UserContext, mode: AnalysisLock, holderPid: number, windowMs: number, operation:
  | { prospectId: string; idempotencyKey: string; token: string }
  | { analysisId: string; token: string; payload: string },
): SqlDeadlineTrace {
  const data = Buffer.from(JSON.stringify({
    user: user.userId, org: user.orgId, mode, holderPid, windowMs, ...operation,
  })).toString("hex");
  const text = execFileSync("docker", psqlArgs(ownedStackContainer(state)), {
    input: `
SET statement_timeout = '4s';
CREATE TEMP TABLE reg50_deadline_trace (sample jsonb);
DO $trace$
DECLARE
  v jsonb := convert_from(decode('${data}', 'hex'), 'UTF8')::jsonb;
  v_org uuid := (v->>'org')::uuid;
  v_token uuid := (v->>'token')::uuid;
  v_id uuid := (v->>'analysisId')::uuid;
  v_user text := v->>'user';
  v_key bytea;
  v_deadline bigint;
  v_expires bigint;
  v_mac text;
  v_started timestamptz;
  v_ended timestamptz;
  v_lease timestamptz;
  v_code text := '00000';
  v_context text := '';
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  IF auth.uid() IS DISTINCT FROM v_user THEN RAISE EXCEPTION 'test identity unavailable'; END IF;
  SELECT mac_key INTO STRICT v_key FROM hunter_private.authority WHERE singleton;
  IF v_id IS NOT NULL THEN
    SELECT lease_expires_at INTO STRICT v_lease FROM public.prospect_analysis WHERE id = v_id;
  END IF;
  v_deadline := floor(extract(epoch FROM clock_timestamp()) * 1000) + (v->>'windowMs')::integer;
  v_expires := floor(extract(epoch FROM clock_timestamp())) + 30;
  v_mac := encode(public.hmac(convert_to(array_to_string(
    ARRAY['hunter-v1', encode(convert_to(v_user, 'UTF8'), 'hex'), v_expires::text] ||
    CASE WHEN v_id IS NULL
      THEN ARRAY['analysis-start', v_org::text, v->>'prospectId', v_token::text, v->>'idempotencyKey', v_deadline::text]
      ELSE ARRAY['analysis-finish', v_org::text, v_id::text, v_token::text, v_deadline::text, '-', v->>'payload']
    END, chr(10)), 'UTF8'), v_key, 'sha256'), 'hex');
  v_started := clock_timestamp();
  BEGIN
    IF v_id IS NULL THEN
      PERFORM public.start_prospect_analysis(v_org, (v->>'prospectId')::uuid, v->>'idempotencyKey',
        v_token, v_deadline, v_expires, v_mac);
    ELSE
      PERFORM public.finish_prospect_analysis(v_org, v_id, v_token, v->>'payload', NULL, v_deadline, v_expires, v_mac);
    END IF;
  EXCEPTION WHEN query_canceled OR OTHERS THEN
    GET STACKED DIAGNOSTICS v_code = RETURNED_SQLSTATE, v_context = PG_EXCEPTION_CONTEXT;
  END;
  v_ended := clock_timestamp();
  INSERT INTO reg50_deadline_trace VALUES (jsonb_build_object(
    'code', v_code,
    'phase', CASE
      WHEN strpos(v_context, 'pg_advisory_xact_lock') > 0 THEN 'advisory'
      WHEN strpos(v_context, 'LOCK TABLE public.evidence') > 0 THEN 'evidence-read'
      WHEN strpos(v_context, 'LOCK TABLE public.draft') > 0 THEN 'draft-write'
      WHEN strpos(v_context, 'analysis_time_left') > 0 THEN 'deadline'
      ELSE 'other' END,
    'startRelativeMs', floor(extract(epoch FROM v_started) * 1000) - v_deadline,
    'endRelativeMs', floor(extract(epoch FROM v_ended) * 1000) - v_deadline,
    'leaseRelativeMs', floor(extract(epoch FROM (v_ended - v_lease)) * 1000),
    'held', EXISTS (
      SELECT 1 FROM pg_locks l WHERE l.pid = (v->>'holderPid')::integer AND l.granted AND
        CASE v->>'mode'
          WHEN 'advisory' THEN l.locktype = 'advisory' AND l.classid = 490049 AND l.objid = 1
          WHEN 'evidence-read' THEN l.relation = 'public.evidence'::regclass AND l.mode = 'AccessExclusiveLock'
          WHEN 'draft-write' THEN l.relation = 'public.draft'::regclass AND l.mode = 'ShareLock'
        END
    )
  ));
END
$trace$;
SELECT sample FROM reg50_deadline_trace;`,
    encoding: "utf8", stdio: ["pipe", "pipe", "ignore"], timeout: 6_000,
  });
  const trace = JSON.parse(text) as SqlDeadlineTrace;
  if (process.env.REG50_SQL_TRACE === "1") process.stdout.write(`REG-50 SQL ${mode} ${JSON.stringify(trace)}\n`);
  return trace;
}

describe("REG-48 · persistencia y acceso privado (stack local real)", () => {
  let ownerA: UserContext;
  let ownerB: UserContext;
  let memberA: UserContext;
  let nomemId: string;
  let nomemDb: DataClient;

  beforeAll(async () => {
    // La comprobación viva ya se ejecutó en `loadOwnedStack()` (antes de todo).
    // Aquí solo se verifica que el stack propio RESPONDE, antes de autenticar.
    try {
      await fetch(`${config.url}/`, { signal: AbortSignal.timeout(3000) });
    } catch {
      throw new Error(
        `El stack local no responde en ${config.url}. Lánzalo con: aws amplifygen3 local run`,
      );
    }

    ownerA = await setupUser("owner-a@example.test");
    ownerB = await setupUser("owner-b@example.test");
    memberA = await setupUser("member-a@example.test");
    const nomem = await signIn("nomem@example.test");
    nomemId = nomem.userId;
    nomemDb = createUserDataClient(config, nomem.token);
    expect(ownerA.orgId).not.toBe(ownerB.orgId);
  });

  afterAll(async () => {
    // Re-verifica identidad viva ANTES del cleanup: si el stack ya no es el
    // propio, no se toca nada (no se barren ejecuciones ajenas).
    assertStackOwned(state);

    // Cleanup ACOTADO a los IDs generados por ESTA prueba: deja terminales
    // (append-only) solo las ejecuciones que quedaron activas. Nunca se barre
    // el estado de la organización ni se tocan ejecuciones ajenas.
    for (const [runId, ctx] of createdRunIds) {
      try {
        const run = await ctx.repos.getRun(runId);
        if (run.status === "running") {
          await ctx.repos.transitionRun(runId, "running", "failed").catch(() => undefined);
        } else if (run.status === "queued") {
          await ctx.repos.transitionRun(runId, "queued", "failed").catch(() => undefined);
        }
      } catch {
        /* no-op */
      }
    }
  });

  // -------------------------------------------------------------------------
  // 1. Reconexión real tras interrupción + idempotencia
  // -------------------------------------------------------------------------
  describe("reconexión e idempotencia", () => {
    it("un cliente nuevo con el mismo token sigue operando (reconexión)", async () => {
      const repos = new Repositories(createUserDataClient(config, ownerA.token), ownerA.orgId);
      const org = await repos.getOrganization();
      expect(org.id).toBe(ownerA.orgId);
    });

    it("tras una interrupción de red, la reconexión reintenta sin duplicar", async () => {
      const key = generateIdempotencyKey("reconnect");
      // Cliente con transporte que falla las primeras 2 peticiones de datos.
      const broken = new Repositories(
        createUserDataClient({ ...config, fetch: flakyFetch(2) }, ownerA.token),
        ownerA.orgId,
      );
      await expect(broken.createRun(ownerA.campaignId, key)).rejects.toBeInstanceOf(
        DomainError,
      );

      // Reconexión con un cliente sano: reintento idempotente.
      const first = await ownerA.repos.createRun(ownerA.campaignId, key);
      const second = await ownerA.repos.createRun(ownerA.campaignId, key);
      expect(second.id).toBe(first.id);

      const runs = await ownerA.repos.listRuns({ limit: 10 });
      const withKey = runs.filter((r) => r.idempotencyKey === key);
      expect(withKey).toHaveLength(1);
      await ownerA.repos.transitionRun(first.id, "queued", "failed");
    });
  });

  // -------------------------------------------------------------------------
  // 2. Idempotencia concurrente + una sola ejecución activa GLOBAL
  // -------------------------------------------------------------------------
  describe("idempotencia concurrente y ejecución única global", () => {
    it("N llamadas concurrentes con la misma clave crean una sola ejecución", async () => {
      const key = generateIdempotencyKey("concurrent");
      const results = await Promise.all(
        Array.from({ length: 8 }, () => ownerA.repos.createRun(ownerA.campaignId, key)),
      );
      const ids = new Set(results.map((r: Run) => r.id));
      expect(ids.size).toBe(1);
      await ownerA.repos.transitionRun(results[0].id, "queued", "failed");
    });

    it("rechaza una segunda ejecución activa (global), también entre orgs", async () => {
      const runA = await ownerA.repos.createRun(
        ownerA.campaignId,
        generateIdempotencyKey("active-a"),
      );
      await expect(
        ownerA.repos.createRun(ownerA.campaignId, generateIdempotencyKey("active-b")),
      ).rejects.toBeInstanceOf(ConflictError);
      await expect(
        ownerB.repos.createRun(ownerB.campaignId, generateIdempotencyKey("active-b")),
      ).rejects.toBeInstanceOf(ConflictError);

      await ownerA.repos.transitionRun(runA.id, "queued", "running");
      await ownerA.repos.finalizeRun(runA.id, "completed");

      const runB = await ownerB.repos.createRun(
        ownerB.campaignId,
        generateIdempotencyKey("active-c"),
      );
      expect(runB.status).toBe("queued");
      await ownerB.repos.transitionRun(runB.id, "queued", "failed");
    });

    it("bajo concurrencia (claves distintas) solo se crea UNA ejecución activa", async () => {
      const keys = Array.from({ length: 6 }, () => generateIdempotencyKey("race"));
      const results = await Promise.allSettled(
        keys.map((k) => ownerA.repos.createRun(ownerA.campaignId, k)),
      );
      const fulfilled = results.filter(
        (r): r is PromiseFulfilledResult<Run> => r.status === "fulfilled",
      );
      expect(fulfilled).toHaveLength(1);
      expect(results.filter((r) => r.status === "rejected")).toHaveLength(5);
      await ownerA.repos.transitionRun(fulfilled[0].value.id, "queued", "failed");
    });

    it("la misma clave en otra campaña es conflicto (secuencial y en carrera)", async () => {
      const campB = await ownerA.repos.createCampaign({
        name: "Campaña B (ficticia)",
        sector: "software",
        market: "ES",
        query: "otra consulta",
        maxResults: 10,
        enabled: false,
      });
      const key = generateIdempotencyKey("camp-mismatch");
      const runA = await ownerA.repos.createRun(ownerA.campaignId, key);
      await expect(ownerA.repos.createRun(campB.id, key)).rejects.toBeInstanceOf(ConflictError);
      await ownerA.repos.transitionRun(runA.id, "queued", "failed");

      // Carrera: misma clave, dos campañas distintas a la vez.
      const key2 = generateIdempotencyKey("camp-race");
      const race = await Promise.allSettled([
        ownerA.repos.createRun(ownerA.campaignId, key2),
        ownerA.repos.createRun(campB.id, key2),
      ]);
      const won = race.filter((r) => r.status === "fulfilled");
      const lost = race.filter((r) => r.status === "rejected");
      expect(won).toHaveLength(1);
      expect(lost).toHaveLength(1);
      const winner = (won[0] as PromiseFulfilledResult<Run>).value;
      await ownerA.repos.transitionRun(winner.id, "queued", "failed");
    });
  });

  // -------------------------------------------------------------------------
  // 3. Máquina de estados + contrato de escritura (append-only)
  // -------------------------------------------------------------------------
  it("REG-49: claim atómico, aislamiento, evidencia, fallos y cuota global", async () => {
    // Only the explicitly-owned integration stack, never an existing shared DB.
    // COPY data goes over stdin, not argv, SQL statement text, stdout or logs.
    const localKey = randomBytes(32).toString("hex");
    // Inspect effective ACLs without assuming amplify_admin can SET ROLE.
    // The exact two rows also require both roles, the schema and the table
    // to exist; an empty result or connection error cannot prove denial.
    const checkAuthorityAcl = `
      SELECT r.rolname,
             has_schema_privilege(r.oid, n.oid, 'USAGE'),
             has_schema_privilege(r.oid, n.oid, 'CREATE'),
             has_table_privilege(r.oid, c.oid, 'SELECT'),
             has_table_privilege(r.oid, c.oid, 'INSERT'),
             has_table_privilege(r.oid, c.oid, 'UPDATE'),
             has_table_privilege(r.oid, c.oid, 'DELETE'),
             has_any_column_privilege(r.oid, c.oid, 'SELECT'),
             has_any_column_privilege(r.oid, c.oid, 'INSERT'),
             has_any_column_privilege(r.oid, c.oid, 'UPDATE')
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        CROSS JOIN pg_catalog.pg_roles r
       WHERE n.nspname = 'hunter_private' AND c.relname = 'authority' AND c.relkind = 'r'
         AND r.rolname IN ('anon', 'authenticated')
       ORDER BY r.rolname;
    `;
    const authorityAcl = execFileSync("docker", [
      "exec", "-i", ownedStackContainer(state), "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1",
      "-U", "amplify_admin", "-d", "amplify",
    ], {
      input: `COPY hunter_private.authority (mac_key) FROM STDIN;\n\\\\x${localKey}\n\\.\n${checkAuthorityAcl}`,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 5_000,
    });
    expect(authorityAcl.trim().split("\n")).toEqual([
      "anon|f|f|f|f|f|f|f|f|f",
      "authenticated|f|f|f|f|f|f|f|f|f",
    ]);
    const campaign = (repos: Repositories, enabled: boolean, maxResults = 20) => repos.createCampaign({
      name: "Campaña Hunter ficticia", sector: "software", market: "ES",
      query: "solo fixtures", maxResults, enabled,
    });
    const [a, b, disabled] = await Promise.all([
      campaign(ownerA.repos, true, 1000), campaign(ownerB.repos, true, 1), campaign(ownerA.repos, false),
    ]);
    const args = (campaignId: string) => ({ campaignId, idempotencyKey: generateIdempotencyKey("hunter") });
    const first = args(a.id);
    const originalSearch = FakeSearchProvider.prototype.search;
    const search = vi.spyOn(FakeSearchProvider.prototype, "search");
    vi.stubEnv("HUNTER_RPC_KEY", localKey);
    try {
      const attemptedClaim = {
        p_organization_id: ownerA.orgId, p_campaign_id: a.id, p_idempotency_key: first.idempotencyKey,
        p_claim_token: randomUUID(), p_expires: Math.floor(Date.now() / 1000) + 30, p_mac: "0".repeat(64),
      };
      const directStart = await ownerA.db.rpc("start_hunter", attemptedClaim);
      expect(directStart.error?.code).toBe("42501");
      const signedStart = signHunterRequest(ownerA.userId, [
        "start", ownerA.orgId, a.id, attemptedClaim.p_claim_token, first.idempotencyKey,
      ]);
      const wrongMember = await memberA.db.rpc("start_hunter", { ...attemptedClaim, ...signedStart });
      expect(wrongMember.error?.code).toBe("42501");
      const tamperedStart = await ownerA.db.rpc("start_hunter", {
        ...attemptedClaim, ...signedStart, p_idempotency_key: generateIdempotencyKey("tampered"),
      });
      expect(tamperedStart.error?.code).toBe("42501");

      await expect(runProspectSearch(ownerA.repos, args(b.id))).rejects.toBeInstanceOf(NotFoundError);
      await expect(runProspectSearch(new Repositories(ownerA.db, ownerB.orgId, ownerA.userId), args(b.id)))
        .rejects.toBeInstanceOf(ForbiddenError);
      await expect(runProspectSearch(new Repositories(nomemDb, ownerA.orgId, nomemId), first)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(runProspectSearch(new Repositories(createAnonDataClient(config), ownerA.orgId, ownerA.userId), first))
        .rejects.toBeInstanceOf(ForbiddenError);
      await expect(runProspectSearch(ownerA.repos, args(disabled.id))).rejects.toMatchObject({ code: "VALIDATION" });
      expect(search).not.toHaveBeenCalled();

      const legacy = args(a.id);
      const legacyRun = await ownerA.repos.createRun(a.id, legacy.idempotencyKey);
      await expect(runProspectSearch(ownerA.repos, legacy)).rejects.toThrow(/ajena a Hunter/u);
      await expect(runProspectSearch(ownerA.repos, first)).rejects.toBeInstanceOf(ConflictError);
      await ownerA.repos.transitionRun(legacyRun.id, "queued", "running");
      await expect(runProspectSearch(ownerA.repos, first)).rejects.toBeInstanceOf(ConflictError);
      await ownerA.repos.finalizeRun(legacyRun.id, "failed");
      await expect(runProspectSearch(ownerA.repos, legacy)).rejects.toThrow(/ajena a Hunter/u);

      const staleLegacy = args(b.id);
      const stale = await ownerB.repos.createRun(b.id, staleLegacy.idempotencyKey);
      await new Promise((resolve) => setTimeout(resolve, 30_100));
      const expiredProof = await ownerA.db.rpc("start_hunter", { ...attemptedClaim, ...signedStart });
      expect(expiredProof.error?.code).toBe("42501");
      await expect(runProspectSearch(ownerA.repos, first)).rejects.toThrow(/ejecución activa/u);
      expect(await ownerB.repos.getRun(stale.id)).toEqual(stale);
      expect(await ownerB.repos.transitionRun(stale.id, "queued", "running")).toMatchObject({
        id: stale.id, status: "running", startedAt: expect.any(String),
      });
      await expect(runProspectSearch(ownerA.repos, first)).rejects.toThrow(/ejecución activa/u);
      await ownerB.repos.finalizeRun(stale.id, "failed");
      await expect(runProspectSearch(ownerB.repos, staleLegacy)).rejects.toThrow(/ajena a Hunter/u);
      const release = Promise.withResolvers<void>();
      const entered = Promise.withResolvers<void>();
      search.mockImplementationOnce(async function (this: FakeSearchProvider, input, limits) {
        entered.resolve();
        await release.promise;
        return originalSearch.call(this, input, limits);
      });
      const pending = runProspectSearch(ownerA.repos, first);
      let completed: Run;
      try {
        await Promise.race([entered.promise, pending]);
        expect(search).toHaveBeenCalledOnce();
        expect(search.mock.calls[0][1].maxResults).toBe(20);
        const [replayA, replayB] = await Promise.all([
          runProspectSearch(ownerA.repos, first), runProspectSearch(memberA.repos, first),
          expect(runProspectSearch(ownerB.repos, args(b.id))).rejects.toBeInstanceOf(ConflictError),
          expect(runProspectSearch(ownerA.repos, { ...first, campaignId: disabled.id }))
            .rejects.toBeInstanceOf(ConflictError),
        ]);
        expect(replayA.status).toBe("running");
        expect(replayB.id).toBe(replayA.id);
        await Promise.all([
          expect(ownerA.repos.finalizeRun(replayA.id, "failed")).rejects.toBeInstanceOf(ConflictError),
          expect(ownerA.repos.finishHunter(replayA.id, randomUUID(), [], "SEARCH_PROVIDER_FAILED"))
            .rejects.toBeInstanceOf(NotFoundError),
        ]);
      } finally {
        release.resolve();
        completed = await pending;
      }
      expect(completed).toMatchObject({ status: "completed", totalFound: 2, costEstimate: 0 });
      expect(await runProspectSearch(ownerA.repos, first)).toEqual(completed);
      expect(search).toHaveBeenCalledOnce();
      await expect(ownerB.repos.getRun(completed.id)).rejects.toBeInstanceOf(NotFoundError);

      // Same fixture/domain is distinct per org; repeated search in the same
      // org keeps the prospect ID and doesn't duplicate its evidence.
      const aProspect = (await ownerA.repos.listProspects()).find((p) => p.normalizedDomain === "lumen.hunter.example")!;
      expect(aProspect).toMatchObject({ name: "Estudio Lumen (ficticio)" });
      const evidence = await ownerA.repos.listEvidence(aProspect.id);
      expect(evidence).toHaveLength(2);
      expect(evidence).toContainEqual(expect.objectContaining({
        sourceUrl: "https://lumen.hunter.example/fixture/perfil", signalKind: "fact",
        excerpt: expect.stringContaining("Ficha sintética"),
      }));
      expect(new Date(evidence[0].observedAt).toISOString()).toBe("2026-12-01T09:00:00.000Z");

      // Retry literal signed RPC requests (same expiry, MAC, token and body)
      // after their original writes have been acknowledged.
      const bToken = randomUUID();
      const bStart = {
        p_organization_id: ownerB.orgId, p_campaign_id: b.id, p_idempotency_key: first.idempotencyKey,
        p_claim_token: bToken,
        ...signHunterRequest(ownerB.userId, ["start", ownerB.orgId, b.id, bToken, first.idempotencyKey]),
      };
      const bClaim = await ownerB.db.rpc("start_hunter", bStart);
      expect(bClaim).toMatchObject({ error: null, data: { run: { status: "running" }, maxResults: 1 } });
      const bRun = (bClaim.data as { run: { id: string } }).run;
      expect(await ownerB.db.rpc("start_hunter", bStart)).toMatchObject({
        error: null, data: { run: bRun, query: null, maxResults: null },
      });
      const bPayload = JSON.stringify([{
        domain: aProspect.normalizedDomain, title: aProspect.name, website: aProspect.website,
        source: evidence[0].sourceUrl, excerpt: evidence[0].excerpt,
        observed_at: new Date(evidence[0].observedAt).toISOString(),
      }]);
      const bFinish = {
        p_organization_id: ownerB.orgId, p_run_id: bRun.id, p_claim_token: bToken,
        p_results: bPayload, p_error_code: null,
        ...signHunterRequest(ownerB.userId, ["finish", ownerB.orgId, bRun.id, bToken, "-", bPayload]),
      };
      const bClosed = await ownerB.db.rpc("finish_hunter", bFinish);
      expect(bClosed).toMatchObject({ error: null, data: { status: "completed", total_found: 1 } });
      const bProspect = (await ownerB.repos.listProspects()).find((p) => p.normalizedDomain === aProspect.normalizedDomain)!;
      expect(bProspect.id).not.toBe(aProspect.id);
      const bEvidence = await ownerB.repos.listEvidence(bProspect.id);
      expect(bEvidence).toHaveLength(1);
      expect(await ownerB.db.rpc("start_hunter", bStart)).toMatchObject({
        error: null, data: { run: bClosed.data, query: null, maxResults: null },
      });
      expect(await ownerB.db.rpc("finish_hunter", bFinish)).toMatchObject({ error: null, data: bClosed.data });
      expect(await ownerB.repos.listEvidence(bProspect.id)).toEqual(bEvidence);
      expect(await ownerB.repos.getProspect(bProspect.id)).toEqual(bProspect);
      expect(await ownerB.repos.listEvidence(aProspect.id)).toEqual([]);

      search.mockImplementationOnce(async function (this: FakeSearchProvider, input, limits) {
        const [valid] = await originalSearch.call(this, input, limits);
        return [valid, { ...valid, sourceUrl: "https://invalid.example" }];
      });
      expect(await runProspectSearch(ownerA.repos, args(a.id))).toMatchObject({
        status: "partial", errorCode: "SEARCH_INVALID_RESULTS", totalFound: 1,
      });
      expect((await ownerA.repos.listProspects()).filter((p) => p.normalizedDomain === aProspect.normalizedDomain))
        .toEqual([aProspect]);
      expect(await ownerA.repos.listEvidence(aProspect.id)).toEqual(evidence);

      search.mockRejectedValueOnce(new TransientSearchError("no exponer"))
        .mockRejectedValueOnce(new TransientSearchError("no exponer"));
      const failedArgs = args(a.id);
      const failed = await runProspectSearch(ownerA.repos, failedArgs);
      expect(failed).toMatchObject({ status: "failed", errorCode: "SEARCH_PROVIDER_FAILED", totalFound: 0 });
      expect(await runProspectSearch(ownerA.repos, failedArgs)).toEqual(failed);
      // Claim without a terminal write models process loss. Use the real DB
      // lease, without changing the clock or disabling history protection.
      const abandoned = args(b.id);
      const abandonedToken = randomUUID();
      const claim = await ownerB.repos.startHunter(b.id, abandoned.idempotencyKey, abandonedToken);
      expect(claim.run.status).toBe("running");
      await expect(createProspectAnalysis(ownerA, config).analyzeProspect({
        prospectId: aProspect.id, idempotencyKey: generateIdempotencyKey("during-hunter"),
      })).rejects.toBeInstanceOf(ConflictError);
      const synthetic = {
        domain: "lumen.hunter.example", title: "Lumen (ficticio)", website: "https://lumen.hunter.example",
        source: "https://lumen.hunter.example/fixture/perfil", observed_at: "2026-12-01T09:00:00.000Z",
        excerpt: "Ficha sintética",
      };
      const payload = JSON.stringify([synthetic]);
      const finishArgs = {
        p_organization_id: ownerB.orgId, p_run_id: claim.run.id, p_claim_token: abandonedToken,
        p_results: payload, p_error_code: null, p_expires: attemptedClaim.p_expires, p_mac: attemptedClaim.p_mac,
      };
      const directFinish = await ownerB.db.rpc("finish_hunter", {
        ...finishArgs, p_expires: Math.floor(Date.now() / 1000) + 30,
      });
      expect(directFinish.error?.code).toBe("42501");
      const signedFinish = signHunterRequest(ownerB.userId, [
        "finish", ownerB.orgId, claim.run.id, abandonedToken, "-", payload,
      ]);
      const tampered = await ownerB.db.rpc("finish_hunter", {
        ...finishArgs, ...signedFinish, p_results: "[]",
      });
      expect(tampered.error?.code).toBe("42501");
      await expect(ownerA.repos.finishHunter(claim.run.id, abandonedToken, [], null))
        .rejects.toBeInstanceOf(NotFoundError);
      await expect(new Repositories(ownerA.db, ownerB.orgId, ownerA.userId)
        .finishHunter(claim.run.id, abandonedToken, [], null)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(ownerB.repos.finishHunter(claim.run.id, abandonedToken, [synthetic, synthetic], null))
        .rejects.toMatchObject({ code: "VALIDATION" });
      await expect(ownerB.repos.finishHunter(claim.run.id, abandonedToken, [
        { ...synthetic, observed_at: "2099-12-01T09:00:00.000Z" },
      ], null)).rejects.toMatchObject({ code: "VALIDATION" });
      await expect(ownerB.repos.finishHunter(claim.run.id, abandonedToken, [
        { ...synthetic, observed_at: "2026-02-30T09:00:00.000Z" },
      ], null)).rejects.toMatchObject({ code: "VALIDATION" });
      // All five fresh reservations still fit in the daily budget despite
      // the exact signed replays above. The next fresh claim is denied.
      expect(search).toHaveBeenCalledTimes(4);
      await new Promise((resolve) => setTimeout(resolve, 30_100));
      await expect(runProspectSearch(ownerB.repos, args(b.id))).rejects.toBeInstanceOf(RateLimitedError);
      const expired = await runProspectSearch(ownerB.repos, abandoned);
      expect(expired).toMatchObject({ id: claim.run.id, status: "failed", errorCode: "SEARCH_EXPIRED" });
      expect(await ownerB.repos.finishHunter(expired.id, abandonedToken, [], null)).toEqual(expired);
      expect(await runProspectSearch(ownerA.repos, first)).toEqual(completed);
      expect(search).toHaveBeenCalledTimes(4);
    } finally {
      search.mockRestore();
      vi.unstubAllEnvs();
    }
  }, 80_000);

  it.each(["advisory", "evidence-read"] as const)("REG-50: plazo SQL de inicio bajo %s", async (mode) => {
    vi.stubEnv("HUNTER_RPC_KEY", installAnalysisKey());
    try {
      const prospect = (await ownerA.repos.listProspects()).find((row) => row.normalizedDomain === "otra-agenciadigital.es")!;
      const args = { prospectId: prospect.id, idempotencyKey: generateIdempotencyKey(`analysis-${mode}`) };
      const operation = { ...args, token: randomUUID() };
      const before = await ownerA.db.from("prospect_analysis").select("id").order("id");
      expect(before.error).toBeNull();
      await withAnalysisLock(mode, async (holderPid) => {
        const live = traceSqlDeadline(ownerA, mode, holderPid, 500, operation);
        expect(live).toMatchObject({ phase: mode, code: "55P03", held: true });
        expect(live.startRelativeMs).toBeLessThan(-300);
        // NOWAIT for sources; advisory consumes only the remaining SQL budget.
        // The tolerance is for SQL scheduling, not gateway/HTTP delays.
        if (mode === "evidence-read") expect(live.endRelativeMs).toBeLessThan(0);
        else {
          expect(live.endRelativeMs).toBeGreaterThan(-120);
          expect(live.endRelativeMs).toBeLessThan(250);
        }
        const expired = traceSqlDeadline(ownerA, mode, holderPid, -100, operation);
        expect(expired).toMatchObject({ phase: "deadline", code: "57014", held: true });
        expect(expired.startRelativeMs).toBeGreaterThanOrEqual(100);
        if (mode === "evidence-read") {
          const wire: { status: number; retryAfter: string | null }[] = [];
          const transport: typeof fetch = async (input, init) => {
            const response = await fetch(input, init);
            const url = input instanceof Request ? input.url : String(input);
            if (url.includes("/rpc/start_prospect_analysis")) {
              wire.push({ status: response.status, retryAfter: response.headers.get("retry-after") });
            }
            return response;
          };
          const commands = createProspectAnalysis(ownerA, { ...config, fetch: transport });
          await expect(commands.analyzeProspect(args)).rejects.toMatchObject({ code: "UNAVAILABLE" });
          // Regression: default SDK transparently resent this POST after the
          // 503 + Retry-After. One wire response proves it didn't resend.
          expect(wire).toHaveLength(1);
          expect(wire[0].status).toBe(503);
          expect(Number(wire[0].retryAfter)).toBeGreaterThan(0);
        }
      });
      const late = traceSqlDeadline(ownerA, mode, 0, -100, operation);
      expect(late).toMatchObject({ phase: "deadline", code: "57014", held: false });
      const after = await ownerA.db.from("prospect_analysis").select("id").order("id");
      expect(after).toMatchObject({ data: before.data, error: null });
      const commands = createProspectAnalysis(ownerA, config);
      const recovered = await commands.analyzeProspect(args);
      expect(recovered).toMatchObject({ status: "insufficient_evidence", draftId: null });
      expect(await commands.analyzeProspect(args)).toEqual(recovered);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("REG-50: cierre contendido, rollback y recuperación de lease vencida", async () => {
    vi.stubEnv("HUNTER_RPC_KEY", installAnalysisKey());
    try {
      let lumen = (await ownerA.repos.listProspects()).find((row) => row.normalizedDomain === "lumen.hunter.example");
      if (!lumen) {
        const c = await ownerA.repos.createCampaign({
          name: "Research fixture", sector: "software", market: "ES", query: "fixture", maxResults: 20, enabled: true,
        });
        expect(await runProspectSearch(ownerA.repos, { campaignId: c.id, idempotencyKey: generateIdempotencyKey("hunter") }))
          .toMatchObject({ status: "completed" });
        lumen = (await ownerA.repos.listProspects()).find((row) => row.normalizedDomain === "lumen.hunter.example")!;
      }
      const sources = (await ownerA.repos.listEvidence(lumen.id)).map((e) => ({
        id: e.id, sourceUrl: e.sourceUrl, observedAt: new Date(e.observedAt).toISOString(), excerpt: e.excerpt ?? "",
      }));
      const facts = groundedFacts(lumen.normalizedDomain, sources);
      const scoring = scoreFacts(facts);
      expect(scoring.score).toBe(90);
      const payload = JSON.stringify({
        findings: findingsFor(facts), ...scoring, body: draftText(facts.map((f) => f.signal)),
      });
      const org = ownerA.orgId;
      const args = { prospectId: lumen.id, idempotencyKey: generateIdempotencyKey("analysis-lease") };
      const token = randomUUID();
      const draftBefore = await ownerA.repos.listAnalysisDrafts(lumen.id);
      const scoreBefore = (await ownerA.repos.getProspect(lumen.id)).score;
      const lease = Date.now() + 2_500;
      const claim = await ownerA.db.rpc("start_prospect_analysis", {
        p_organization_id: org, p_prospect_id: args.prospectId, p_idempotency_key: args.idempotencyKey,
        p_claim_token: token, p_deadline_ms: lease,
        ...signHunterRequest(ownerA.userId, ["analysis-start", org, args.prospectId, token, args.idempotencyKey, String(lease)]),
      });
      expect(claim.error).toBeNull();
      const analysisId = (claim.data as { result: { analysisId: string } }).result.analysisId;
      const operation = { analysisId, token, payload };
      await withAnalysisLock("draft-write", async (holderPid) => {
        const trace = traceSqlDeadline(ownerA, "draft-write", holderPid, 500, operation);
        expect(trace).toMatchObject({ phase: "draft-write", code: "55P03", held: true });
        expect(trace.startRelativeMs).toBeLessThan(-300);
        expect(trace.endRelativeMs).toBeGreaterThan(-120);
        expect(trace.endRelativeMs).toBeLessThan(250);
      });
      expect(await until(() => Date.now() > lease + 25, 4_000, 20)).toBe(true);
      // Supply a new, still-live RPC cutoff to demonstrate that the original
      // expired lease independently prevents publishing once the lock is gone.
      const late = traceSqlDeadline(ownerA, "draft-write", 0, 700, operation);
      expect(late).toMatchObject({ phase: "deadline", code: "57014", held: false });
      expect(late.leaseRelativeMs).toBeGreaterThanOrEqual(0);
      expect(late.endRelativeMs).toBeLessThan(0);
      expect(await ownerA.repos.listAnalysisDrafts(lumen.id)).toEqual(draftBefore);
      expect((await ownerA.repos.getProspect(lumen.id)).score).toBe(scoreBefore);
      expect(await ownerA.db.from("prospect_analysis_evidence").select("evidence_id").eq("analysis_id", analysisId))
        .toMatchObject({ data: [], error: null });
      expect(await ownerA.db.from("prospect_analysis").select("status, draft_id, findings, score").eq("id", analysisId).single())
        .toMatchObject({ data: { status: "running", draft_id: null, findings: [], score: null }, error: null });
      const otherOrg = await ownerB.repos.createRun(ownerB.campaignId, generateIdempotencyKey("after-analysis-lease"));
      await ownerB.repos.transitionRun(otherOrg.id, "queued", "running");
      await ownerB.repos.finalizeRun(otherOrg.id, "failed");
      const commands = createProspectAnalysis(ownerA, config);
      const recovered = await commands.analyzeProspect(args);
      expect(recovered).toMatchObject({ analysisId, status: "failed", errorCode: "ANALYSIS_TIMEOUT", draftId: null });
      expect(await commands.analyzeProspect(args)).toEqual(recovered);
      const delta = (await ownerA.repos.listProspects()).find((row) => row.normalizedDomain === "delta.hunter.example")!;
      const fresh = await commands.analyzeProspect({
        prospectId: delta.id, idempotencyKey: generateIdempotencyKey("analysis-after-lease"),
      });
      expect(fresh).toMatchObject({ status: "scored", score: 50 });
      expect(fresh.analysisId).not.toBe(analysisId);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("REG-50: análisis sintético, cuota, atomicidad, aislamiento y revisión", async () => {
    const localKey = installAnalysisKey();
    const protectedAcl = execFileSync("docker", [
      "exec", "-i", ownedStackContainer(state), "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1",
      "-U", "amplify_admin", "-d", "amplify",
    ], {
      input: `
SELECT has_column_privilege('authenticated','public.prospect_analysis','claim_hash','SELECT'),
       has_table_privilege('authenticated','public.prospect_analysis','INSERT,UPDATE,DELETE,TRUNCATE'),
       has_table_privilege('authenticated','public.prospect_analysis_evidence','INSERT,UPDATE,DELETE,TRUNCATE'),
       has_table_privilege('authenticated','public.hunter_reservation','SELECT'),
       has_any_column_privilege('anon','public.prospect_analysis','SELECT');
`,
      encoding: "utf8", stdio: ["pipe", "pipe", "ignore"], timeout: 5_000,
    });
    expect(protectedAcl.trim()).toBe("f|f|f|f|f");
    vi.stubEnv("HUNTER_RPC_KEY", localKey);
    vi.stubEnv("PROSPECT_ANALYSIS_DEADLINE_MS", "9000");
    const server = (ctx: UserContext, transport = config) => createProspectAnalysis(ctx, transport);
    const commands = server(ownerA);
    const args = (prospectId: string) => ({ prospectId, idempotencyKey: generateIdempotencyKey("analysis") });
    const draftProvider = vi.spyOn(FakeDraftProvider.prototype, "create");
    const originalResearch = FakeResearchProvider.prototype.analyze;
    const research = vi.spyOn(FakeResearchProvider.prototype, "analyze");
    try {
      // With the full suite, reuse the evidence already persisted by REG-49;
      // when this test alone runs, persist the very same offline fixture.
      let prospects = await ownerA.repos.listProspects();
      const sharedHunterFixtures = prospects.some((p) => p.normalizedDomain === "lumen.hunter.example");
      let campaignId = ownerA.campaignId;
      if (!sharedHunterFixtures) {
        const c = await ownerA.repos.createCampaign({
          name: "Research fixture", sector: "software", market: "ES", query: "fixture", maxResults: 20, enabled: true,
        });
        expect(await runProspectSearch(ownerA.repos, { campaignId: c.id, idempotencyKey: generateIdempotencyKey("hunter") }))
          .toMatchObject({ status: "completed" });
        campaignId = c.id;
        prospects = await ownerA.repos.listProspects();
      }
      const lumen = prospects.find((p) => p.normalizedDomain === "lumen.hunter.example")!;
      const delta = prospects.find((p) => p.normalizedDomain === "delta.hunter.example")!;
      const trusted = await ownerA.db.from("evidence").select("*").eq("prospect_id", lumen.id);
      expect(trusted.data).toHaveLength(2);
      const [source] = trusted.data!;
      expect(source.hunter_run_id).not.toBeNull();
      const runBefore = await ownerA.repos.getRun(source.hunter_run_id!);
      const payload = args(lumen.id);
      const noAuth = createAnonDataClient(config);
      const attemptedStart = {
        p_organization_id: ownerA.orgId, p_prospect_id: lumen.id, p_idempotency_key: payload.idempotencyKey,
        p_claim_token: randomUUID(), p_deadline_ms: Date.now() + 9_000, p_expires: Math.floor(Date.now() / 1000) + 30,
        p_mac: "0".repeat(64),
      };
      expect((await ownerA.db.rpc("start_prospect_analysis", attemptedStart)).error?.code).toBe("42501");
      const validStartProof = signHunterRequest(ownerA.userId, ["analysis-start", ownerA.orgId, lumen.id,
        attemptedStart.p_claim_token, payload.idempotencyKey, String(attemptedStart.p_deadline_ms)]);
      expect((await memberA.db.rpc("start_prospect_analysis", { ...attemptedStart, ...validStartProof })).error?.code).toBe("42501");
      expect((await ownerA.db.rpc("start_prospect_analysis", {
        ...attemptedStart, ...validStartProof, p_prospect_id: delta.id,
      })).error?.code).toBe("42501");
      expect((await noAuth.rpc("start_prospect_analysis", attemptedStart)).error).not.toBeNull();
      expect((await nomemDb.rpc("start_prospect_analysis", attemptedStart)).error?.code).toBe("42501");
      await expect(server(ownerB).analyzeProspect(payload)).rejects.toBeInstanceOf(NotFoundError);
      await expect(commands.analyzeProspect({ ...payload, organizationId: ownerB.orgId })).rejects.toBeInstanceOf(ValidationError);
      await expect(commands.analyzeProspect({ ...payload, prospectId: "not-a-uuid" })).rejects.toBeInstanceOf(ValidationError);
      await expect(commands.analyzeProspect({ ...payload, idempotencyKey: " a;--" })).rejects.toBeInstanceOf(ValidationError);
      expect(research).not.toHaveBeenCalled();

      const before = await ownerA.repos.createRun(ownerA.campaignId, generateIdempotencyKey("analysis-legacy"));
      try {
        await expect(commands.analyzeProspect(payload)).rejects.toBeInstanceOf(ConflictError);
      } finally {
        await ownerA.repos.transitionRun(before.id, "queued", "running");
        await ownerA.repos.finalizeRun(before.id, "failed");
      }
      const entered = Promise.withResolvers<void>();
      const unblock = Promise.withResolvers<void>();
      research.mockImplementationOnce(async (input, signal) => {
        entered.resolve();
        await unblock.promise;
        return originalResearch.call(new FakeResearchProvider(), input, signal);
      });
      const pending = commands.analyzeProspect(payload);
      let result: AnalysisResult;
      try {
        await Promise.race([entered.promise, pending]);
        const replay = await server(memberA).analyzeProspect(payload);
        expect(replay).toMatchObject({ status: "running", findings: [], score: null, draftId: null, provenance: "synthetic" });
        expect(await ownerA.db.from("prospect").select("score").eq("id", lumen.id).single())
          .toMatchObject({ data: { score: null }, error: null });
        await expect(commands.analyzeProspect(args(delta.id))).rejects.toBeInstanceOf(ConflictError);
        await expect(server(ownerB).analyzeProspect(args((await ownerB.repos.listProspects())[0].id)))
          .rejects.toBeInstanceOf(ConflictError);
        await expect(ownerB.repos.createRun(ownerB.campaignId, generateIdempotencyKey("during-analysis")))
          .rejects.toBeInstanceOf(ConflictError);
        if (!sharedHunterFixtures) {
          await expect(runProspectSearch(ownerA.repos, { campaignId, idempotencyKey: generateIdempotencyKey("during-analysis") }))
            .rejects.toBeInstanceOf(ConflictError);
        }
        await expect(commands.analyzeProspect({ ...payload, prospectId: delta.id })).rejects.toBeInstanceOf(ConflictError);
        expect(research).toHaveBeenCalledTimes(1);
      } finally {
        unblock.resolve();
        result = await pending;
      }
      expect(result).toMatchObject({ prospectId: lumen.id, status: "scored", score: 90,
        provenance: "synthetic", scoreVersion: "reg50-v1", errorCode: null, draftId: expect.any(String) });
      expect(result.findings).toHaveLength(2);
      expect(result.scoreReasons.map((r) => r.points)).toEqual([40, 30, 20]);
      const evidenceIds = trusted.data!.map((e) => e.id).sort();
      expect(result.findings.flatMap((f) => f.kind === "fact" ? [f.evidence.id] : []).sort()).toEqual(evidenceIds);
      expect(await ownerA.repos.getProspect(lumen.id)).toMatchObject({ scoreReasons: result.scoreReasons, scoreProvenance: "synthetic" });
      expect(await commands.analyzeProspect(payload)).toEqual(result);
      expect(research).toHaveBeenCalledTimes(1);
      expect(draftProvider).toHaveBeenCalledTimes(1);
      expect(await ownerA.repos.getRun(runBefore.id)).toEqual(runBefore);
      const draftId = result.draftId!;
      const draft = await ownerA.repos.getAnalysisDraft(draftId);
      expect(draft).toMatchObject({ status: "pending_review", provenance: "synthetic",
        body: expect.stringMatching(/^\[BORRADOR SINTÉTICO · NO ENVIAR\]/u) });
      expect(draft.evidenceIds.sort()).toEqual(evidenceIds);
      await expect(ownerA.repos.getDraft(draftId)).rejects.toBeInstanceOf(NotFoundError);
      await expect(ownerB.repos.getAnalysisDraft(draftId)).rejects.toBeInstanceOf(NotFoundError);
      const legacyDraft = await ownerA.repos.createDraft({
        prospectId: lumen.id, body: "Borrador legítimo de REG-48 en el mismo prospecto",
        evidenceIds: [source.id],
      });
      expect(await ownerA.repos.getDraft(legacyDraft.id)).toMatchObject({ provenance: null, evidenceIds: [source.id] });
      await expect(ownerA.repos.getAnalysisDraft(legacyDraft.id)).rejects.toBeInstanceOf(NotFoundError);
      expect((await ownerA.repos.listDrafts(lumen.id)).map((d) => d.id)).toEqual([legacyDraft.id]);
      expect((await ownerA.repos.listAnalysisDrafts(lumen.id)).map((d) => d.id)).toEqual([draftId]);
      await expect(commands.reviewDraft({ draftId: legacyDraft.id, decision: "approved" })).rejects.toBeInstanceOf(NotFoundError);
      expect((await ownerA.db.rpc("create_draft", {
        p_prospect_id: lumen.id, p_body: draft.body, p_evidence_ids: [source.id],
      })).error).not.toBeNull();
      const directDraft = { organization_id: ownerA.orgId, prospect_id: lumen.id, body: "Borrador legacy de prueba" };
      const rawLegacy = await ownerA.db.from("draft").insert(directDraft).select("id").single();
      expect(rawLegacy.error).toBeNull();
      await expect(ownerA.repos.getAnalysisDraft(rawLegacy.data!.id)).rejects.toBeInstanceOf(NotFoundError);
      expect((await ownerA.repos.listAnalysisDrafts(lumen.id)).map((d) => d.id)).toEqual([draftId]);
      expect((await ownerA.db.from("draft").insert({ ...directDraft, provenance: "synthetic" })).error).not.toBeNull();
      expect((await ownerA.db.from("draft").insert({ ...directDraft, body: ` \n${draft.body}` })).error).not.toBeNull();
      expect((await ownerA.db.from("draft").update({ provenance: "synthetic" }).eq("id", legacyDraft.id)).error).not.toBeNull();
      expect((await ownerA.db.from("draft").update({ body: draft.body }).eq("id", legacyDraft.id)).error).not.toBeNull();
      expect((await ownerA.db.from("official_analysis_draft").delete().eq("id", draftId)).error).not.toBeNull();
      const legacySource = await ownerA.repos.createEvidence({
        prospectId: lumen.id, sourceUrl: "https://lumen.hunter.example/fixture/legacy",
        observedAt: source.observed_at, excerpt: "Nota legítima de REG-48, no acreditada por Hunter",
        signalKind: "fact", confidence: null,
      });
      const legacyLink = {
        prospect_id: lumen.id, organization_id: ownerA.orgId, evidence_id: legacySource.id,
      };
      expect((await ownerA.db.from("draft_evidence").insert({
        ...legacyLink, draft_id: draftId,
      })).error).not.toBeNull();
      expect((await ownerA.db.from("draft_evidence").insert({ ...legacyLink, draft_id: legacyDraft.id })).error).toBeNull();
      const movedLink = await ownerA.db.from("draft_evidence").update({ draft_id: draftId })
        .eq("draft_id", legacyDraft.id).eq("evidence_id", legacySource.id).select("draft_id");
      expect(movedLink.data ?? []).toEqual([]);
      expect((await ownerA.repos.getDraft(legacyDraft.id)).evidenceIds).toContain(legacySource.id);
      expect((await ownerA.repos.getAnalysisDraft(draftId)).evidenceIds.sort()).toEqual(evidenceIds);
      const links = await ownerA.db.from("prospect_analysis_evidence").select("evidence_id").eq("analysis_id", result.analysisId);
      expect(links.data?.map((row) => row.evidence_id).sort()).toEqual(evidenceIds);
      expect(await ownerB.db.from("prospect_analysis").select("id").eq("id", result.analysisId))
        .toMatchObject({ error: null, data: [] });
      expect(await ownerB.db.from("prospect_analysis_evidence").select("evidence_id").eq("analysis_id", result.analysisId))
        .toMatchObject({ error: null, data: [] });
      expect((await noAuth.from("prospect_analysis").select("id")).error).not.toBeNull();
      expect((await ownerA.db.from("prospect_analysis").delete().eq("id", result.analysisId)).error?.code).toBe("42501");
      expect(await ownerA.db.from("draft").update({ status: "approved", body: "forged" }).eq("id", draftId).select("id"))
        .toMatchObject({ data: [] });
      expect(await ownerA.db.from("draft_evidence").delete().eq("draft_id", draftId).select("draft_id"))
        .toMatchObject({ data: [] });
      expect((await ownerA.db.from("prospect").update({ score: 1 }).eq("id", lumen.id)).error?.code).toBe("42501");
      expect(await ownerA.db.from("evidence").update({ excerpt: "forged" }).eq("id", source.id).select("id"))
        .toMatchObject({ data: [] });
      const directReview = await ownerA.db.rpc("review_analysis_draft", {
        p_organization_id: ownerA.orgId, p_draft_id: draftId, p_decision: "approved",
        p_mac: attemptedStart.p_mac, p_expires: attemptedStart.p_expires,
      });
      expect(directReview.error?.code).toBe("42501");
      await expect(server(memberA).reviewDraft({ draftId, decision: "approved" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(server(ownerB).reviewDraft({ draftId, decision: "approved" })).rejects.toBeInstanceOf(NotFoundError);
      expect(await commands.reviewDraft({ draftId, decision: "approved" })).toEqual({ draftId, status: "approved", provenance: "synthetic" });
      await expect(commands.reviewDraft({ draftId, decision: "rejected" })).rejects.toBeInstanceOf(ConflictError);
      expect(await ownerA.repos.getAnalysisDraft(draftId)).toMatchObject({ status: "approved", body: draft.body });

      // A user may still add REG-48 evidence, but cannot mint Hunter provenance.
      const planted = {
        organization_id: ownerA.orgId, prospect_id: delta.id, observed_at: source.observed_at,
        source_url: "https://delta.hunter.example/fixture/forged",
        excerpt: "Ficha sintética: buscamos un socio white-label para desarrollo web.", signal_kind: "fact",
      };
      expect(["42501", "WRITE_CONFLICT"])
        .toContain((await ownerA.db.from("evidence").insert({ ...planted, hunter_run_id: runBefore.id })).error?.code);
      expect((await ownerA.db.from("evidence").insert(planted)).error).toBeNull();
      const fitArgs = args(delta.id);
      const fitOnly = await commands.analyzeProspect(fitArgs);
      expect(fitOnly).toMatchObject({ status: "scored", score: 50, draftId: null });
      expect(fitOnly.scoreReasons.map(({ signal, points }) => [signal, points])).toEqual([["fit", 30], ["evidence", 20]]);
      expect(fitOnly.findings).toHaveLength(2);
      expect(fitOnly.findings[0]).toMatchObject({ kind: "fact", signal: "fit" });
      const fitSource = (await ownerA.repos.listEvidence(delta.id)).find((e) => e.sourceUrl.endsWith("/agencia"))!;
      expect(fitOnly.findings[1]).toEqual({
        kind: "hypothesis", claim: "La agencia podría evaluar un socio externo; no hay intención acreditada.",
        evidence: { id: fitSource.id, sourceUrl: fitSource.sourceUrl, observedAt: new Date(fitSource.observedAt).toISOString(),
          quote: fitSource.excerpt },
      });
      expect(fitOnly.scoreReasons.every((r) => r.evidenceId === fitSource.id)).toBe(true);
      expect(await commands.analyzeProspect(fitArgs)).toEqual(fitOnly);
      const unverified = prospects.find((p) => p.normalizedDomain === "otra-agenciadigital.es")!;
      expect(await commands.analyzeProspect(args(unverified.id))).toMatchObject({
        status: "insufficient_evidence", score: null, scoreReasons: [], draftId: null, findings: [],
      });

      // Neither a fabricated output nor a late adapter can write partially.
      research.mockResolvedValueOnce(JSON.stringify([["intent", randomUUID()]]));
      const invalidResearch = await commands.analyzeProspect(args(lumen.id));
      expect(invalidResearch).toMatchObject({ status: "failed", errorCode: "ANALYSIS_INVALID_OUTPUT", draftId: null });
      draftProvider.mockResolvedValueOnce("respuesta privada no aprobada".repeat(100));
      expect(await commands.analyzeProspect(args(lumen.id))).toMatchObject({
        status: "failed", errorCode: "ANALYSIS_INVALID_OUTPUT", draftId: null,
      });
      research.mockRejectedValueOnce(new Error("no exponer excepción del adaptador"));
      expect(await commands.analyzeProspect(args(lumen.id))).toMatchObject({
        status: "failed", errorCode: "ANALYSIS_PROVIDER_FAILED", findings: [], draftId: null,
      });
      vi.stubEnv("PROSPECT_ANALYSIS_DEADLINE_MS", "1200");
      draftProvider.mockImplementationOnce(() => new Promise(() => {}));
      expect(await commands.analyzeProspect(args(lumen.id))).toMatchObject({
        status: "failed", errorCode: "ANALYSIS_TIMEOUT", draftId: null,
      });
      vi.stubEnv("PROSPECT_ANALYSIS_DEADLINE_MS", "9000");
      expect(await ownerA.repos.getAnalysisDraft(draftId)).toMatchObject({ status: "approved" });
      expect((await ownerA.repos.listAnalysisDrafts(lumen.id)).map((d) => d.id)).toEqual([draftId]);
      expect((await ownerA.repos.getProspect(lumen.id)).score).toBe(90);

      const org = ownerA.orgId;
      const startClaim = (input: ReturnType<typeof args>, token: string, deadline: number) => ownerA.db.rpc("start_prospect_analysis", {
        p_organization_id: org, p_prospect_id: input.prospectId, p_idempotency_key: input.idempotencyKey,
        p_claim_token: token, p_deadline_ms: deadline,
        ...signHunterRequest(ownerA.userId, ["analysis-start", org, input.prospectId, token, input.idempotencyKey, String(deadline)]),
      }).abortSignal(AbortSignal.timeout(3_000));
      // A valid MAC must not make incoherent closes persist anything.
      const invalid = args(lumen.id);
      const claimToken = randomUUID();
      const deadline = Date.now() + 4_500;
      const claim = await startClaim(invalid, claimToken, deadline);
      expect(claim.error).toBeNull();
      const invalidId = (claim.data as { result: { analysisId: string } }).result.analysisId;
      const valid = { findings: result.findings, score: result.score, scoreReasons: result.scoreReasons, body: draft.body };
      const makeClose = (output: unknown, cutoff: number, code: "ANALYSIS_INVALID_OUTPUT" | null = null) => {
        const p_payload = JSON.stringify(output);
        return {
          p_organization_id: org, p_analysis_id: invalidId, p_claim_token: claimToken,
          p_payload, p_error_code: code, p_deadline_ms: cutoff,
          ...signHunterRequest(ownerA.userId, ["analysis-finish", org, invalidId, claimToken, String(cutoff), code ?? "-", p_payload]),
        };
      };
      const directClose = await ownerA.db.rpc("finish_prospect_analysis", { ...makeClose(valid, deadline),
        p_expires: attemptedStart.p_expires, p_mac: attemptedStart.p_mac });
      expect(directClose.error?.code).toBe("42501");
      for (const forged of [
        { ...valid, score: 91 },
        { ...valid, score: 70, findings: [], scoreReasons: [] },
        { ...valid, body: "[BORRADOR SINTÉTICO · NO ENVIAR]\nTexto no derivado de los hechos." },
        { ...valid, findings: result.findings.map((f) => ({ ...f, claim: "Afirmación que la cita no sustenta" })) },
        { ...valid, scoreReasons: valid.scoreReasons.map((r) => ({ ...r, evidenceId: legacySource.id })) },
        { ...valid, findings: [...valid.findings, fitOnly.findings[1]] },
      ]) {
        expect((await ownerA.db.rpc("finish_prospect_analysis", makeClose(forged, deadline))).error?.code).toBe("22023");
      }
      expect((await ownerA.repos.listAnalysisDrafts(lumen.id)).map((d) => d.id)).toEqual([draftId]);
      expect(await ownerA.repos.getProspect(lumen.id)).toMatchObject({ score: 90, scoreReasons: result.scoreReasons });
      expect(await ownerA.db.from("prospect_analysis_evidence").select("evidence_id").eq("analysis_id", invalidId))
        .toMatchObject({ data: [], error: null });
      expect(await ownerA.db.from("prospect_analysis").select("status, draft_id, findings, score").eq("id", invalidId).single())
        .toMatchObject({ data: { status: "running", draft_id: null, findings: [], score: null }, error: null });
      expect(await ownerA.db.rpc("finish_prospect_analysis", makeClose(null, Date.now() + 2_000, "ANALYSIS_INVALID_OUTPUT")))
        .toMatchObject({ data: { analysisId: invalidId, status: "failed", errorCode: "ANALYSIS_INVALID_OUTPUT" }, error: null });

      const next = await commands.analyzeProspect(args(lumen.id));
      expect(await commands.reviewDraft({ draftId: next.draftId, decision: "rejected" })).toMatchObject({ status: "rejected" });
      // Failed and abandoned claims use the same global daily reservation
      // path. Replays still work when that capacity is exhausted.
      const used = await ownerA.db.from("prospect_analysis").select("id");
      expect(used.error).toBeNull();
      for (let n = used.data!.length; n < 20; n++) await commands.analyzeProspect(args(delta.id));
      await expect(server(ownerB).analyzeProspect(args((await ownerB.repos.listProspects())[0].id)))
        .rejects.toBeInstanceOf(RateLimitedError);
      expect(await commands.analyzeProspect(payload)).toEqual(result);
    } finally {
      research.mockRestore();
      draftProvider.mockRestore();
      vi.unstubAllEnvs();
    }
  }, 30_000);

  describe("contrato de escritura de run y estados", () => {
    it("recorre queued → running → completed y fija marcas de tiempo", async () => {
      const run = await ownerA.repos.createRun(
        ownerA.campaignId,
        generateIdempotencyKey("flow"),
      );
      expect(run.status).toBe("queued");
      expect(run.startedAt).toBeNull();

      const running = await ownerA.repos.transitionRun(run.id, "queued", "running");
      expect(running.startedAt).not.toBeNull();

      const done = await ownerA.repos.finalizeRun(run.id, "completed", {
        totalFound: 7,
        totalScored: 3,
        costEstimate: 0.0042,
      });
      expect(done.status).toBe("completed");
      expect(done.finishedAt).not.toBeNull();
      expect(done.totalFound).toBe(7);
      expect(done.costEstimate).toBe(0.0042);
    });

    it("no reabre terminales y hace rollback del estado", async () => {
      const run = await ownerA.repos.createRun(
        ownerA.campaignId,
        generateIdempotencyKey("terminal"),
      );
      await ownerA.repos.transitionRun(run.id, "queued", "running");
      await ownerA.repos.finalizeRun(run.id, "completed");

      await expect(
        ownerA.repos.transitionRun(run.id, "completed", "running"),
      ).rejects.toBeInstanceOf(ConflictError);
      expect((await ownerA.repos.getRun(run.id)).status).toBe("completed");
    });

    it("carrera de transiciones: solo UNA gana", async () => {
      const run = await ownerA.repos.createRun(
        ownerA.campaignId,
        generateIdempotencyKey("transition-race"),
      );
      const race = await Promise.allSettled([
        ownerA.repos.transitionRun(run.id, "queued", "running"),
        ownerA.repos.transitionRun(run.id, "queued", "failed"),
      ]);
      const won = race.filter((r) => r.status === "fulfilled");
      expect(won).toHaveLength(1);
      const final = await ownerA.repos.getRun(run.id);
      if (final.status === "running") {
        await ownerA.repos.finalizeRun(run.id, "failed");
      }
    });

    it("rechaza insertar una ejecución terminal", async () => {
      const res = await ownerA.db
        .from("run")
        .insert({
          organization_id: ownerA.orgId,
          campaign_id: ownerA.campaignId,
          idempotency_key: generateIdempotencyKey("terminal-insert"),
          status: "completed",
        })
        .select()
        .single();
      expect(res.error).toBeTruthy();
    });

    it("rechaza insertar con resultados/timestamps prefijados", async () => {
      const res = await ownerA.db
        .from("run")
        .insert({
          organization_id: ownerA.orgId,
          campaign_id: ownerA.campaignId,
          idempotency_key: generateIdempotencyKey("result-insert"),
          total_found: 5,
          started_at: new Date().toISOString(),
        })
        .select()
        .single();
      expect(res.error).toBeTruthy();
    });

    it("rechaza manipular identidad, timestamps y borrado directo", async () => {
      const run = await ownerA.repos.createRun(
        ownerA.campaignId,
        generateIdempotencyKey("immut"),
      );

      const mutateKey = await ownerA.db
        .from("run")
        .update({ idempotency_key: "tampered" })
        .eq("id", run.id)
        .eq("organization_id", ownerA.orgId);
      expect(mutateKey.error).toBeTruthy();

      const mutateTs = await ownerA.db
        .from("run")
        .update({ started_at: new Date().toISOString() })
        .eq("id", run.id)
        .eq("organization_id", ownerA.orgId);
      expect(mutateTs.error).toBeTruthy();

      const mutateResult = await ownerA.db
        .from("run")
        .update({ total_found: 99 })
        .eq("id", run.id)
        .eq("organization_id", ownerA.orgId);
      expect(mutateResult.error).toBeTruthy();

      const del = await ownerA.db
        .from("run")
        .delete()
        .eq("id", run.id)
        .eq("organization_id", ownerA.orgId);
      expect(del.error).toBeTruthy();

      await ownerA.repos.transitionRun(run.id, "queued", "failed");
    });

    it("los resultados solo se admiten al completar (running → terminal)", async () => {
      const run = await ownerA.repos.createRun(
        ownerA.campaignId,
        generateIdempotencyKey("result-window"),
      );
      // queued → running con resultados → rechazado
      const bad = await ownerA.db
        .from("run")
        .update({ status: "running", total_found: 9 })
        .eq("id", run.id)
        .eq("organization_id", ownerA.orgId);
      expect(bad.error).toBeTruthy();
      await ownerA.repos.transitionRun(run.id, "queued", "failed");
    });

    it("el cliente NO elige id ni timestamps: el sistema los impone (INSERT directo)", async () => {
      const clientId = "aaaaaaaa-0000-0000-0000-0000000000aa";
      const clientCreatedAt = "2000-01-01T00:00:00.000Z";
      const clientUpdatedAt = "1999-01-01T00:00:00.000Z";
      const res = await ownerA.db
        .from("run")
        .insert({
          id: clientId,
          organization_id: ownerA.orgId,
          campaign_id: ownerA.campaignId,
          idempotency_key: generateIdempotencyKey("system-id"),
          created_at: clientCreatedAt,
          updated_at: clientUpdatedAt,
        })
        .select()
        .single();
      expect(res.error).toBeNull();
      const inserted = res.data as
        | { id: string; created_at: string; updated_at: string }
        | null;
      expect(inserted?.id).not.toBe(clientId);
      expect(inserted?.created_at).not.toBe(clientCreatedAt);
      expect(inserted?.updated_at).not.toBe(clientUpdatedAt);
      // Acotar la limpieza también a esta inserción directa.
      createdRunIds.set(inserted!.id, ownerA);
      // limpieza: cerrar la ejecución creada
      await ownerA.repos.transitionRun(inserted!.id, "queued", "failed");
    });
  });

  // -------------------------------------------------------------------------
  // 4. Acceso autorizado / anónimo / sin membresía
  // -------------------------------------------------------------------------
  describe("acceso autorizado / anónimo / sin membresía", () => {
    it("un cliente anónimo no puede leer datos (acceso privado)", async () => {
      const anon = createAnonDataClient(config);
      const campaigns = await anon.from("campaign").select("*").limit(1);
      expect(campaigns.error?.code).toBe("42501");
    });

    it("un usuario autenticado sin membresía no resuelve organización", async () => {
      expect(await listMemberships(nomemDb, nomemId)).toEqual([]);
      await expect(resolveOrganization(nomemDb, nomemId)).rejects.toBeInstanceOf(
        ForbiddenError,
      );
    });
  });

  // -------------------------------------------------------------------------
  // 5. Aislamiento entre organizaciones
  // -------------------------------------------------------------------------
  describe("aislamiento entre organizaciones", () => {
    it("cada organización solo ve sus propios prospectos", async () => {
      const domA = `iso-${Date.now()}.example`;
      await ownerA.repos.createProspect({
        campaignId: ownerA.campaignId,
        normalizedDomain: domA,
        name: "Prospecto A (ficticio)",
        website: null,
        score: null,
        scoreReasons: null,
        status: "new",
      });
      const listA = await ownerA.repos.listProspects();
      const listB = await ownerB.repos.listProspects();
      expect(listA.some((p) => p.normalizedDomain === domA)).toBe(true);
      expect(listB.some((p) => p.normalizedDomain === domA)).toBe(false);
    });

    it("no puede leer el prospecto de otra organización (IDOR)", async () => {
      const created = (await ownerA.repos.listProspects({ limit: 1 }))[0];
      await expect(ownerB.repos.getProspect(created.id)).rejects.toBeInstanceOf(NotFoundError);
    });

    it("no puede actualizar la fila de otra org con selector legítimo; A la ve inalterada", async () => {
      const created = (await ownerA.repos.listProspects({ limit: 1 }))[0];
      const before = await ownerA.repos.getProspect(created.id);
      // Selector LEGÍTIMO (el que usaría un cliente real): solo la clave de
      // la fila, sin filtro de organización. La RLS de update (USING
      // is_org_member) oculta la fila de A a B: 0 filas afectadas.
      const result = await ownerB.db
        .from("prospect")
        .update({ name: "tampered", status: "dismissed" })
        .eq("id", created.id)
        .select();
      expect(result.error).toBeNull();
      expect(result.data ?? []).toHaveLength(0); // cero filas por RLS
      // Verificación desde A: la fila existente quedó intacta (sin escritura).
      const after = await ownerA.repos.getProspect(created.id);
      expect(after.name).toBe(before.name);
      expect(after.status).toBe(before.status);
      expect(after.updatedAt).toBe(before.updatedAt); // ni siquiera el ts movió
    });

    it("cada organización solo ve sus propias campañas", async () => {
      const a = await ownerA.repos.listCampaigns();
      const b = await ownerB.repos.listCampaigns();
      expect(a.every((c) => c.organizationId === ownerA.orgId)).toBe(true);
      expect(b.every((c) => c.organizationId === ownerB.orgId)).toBe(true);
      expect(a.every((c) => c.organizationId !== ownerB.orgId)).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 6. Referencias cruzadas (FK compuestas)
  // -------------------------------------------------------------------------
  describe("rechazo de referencias cruzadas", () => {
    it("no inserta una ejecución que referencia la campaña de otra org", async () => {
      const result = await ownerA.db
        .from("run")
        .insert({
          organization_id: ownerA.orgId,
          campaign_id: ownerB.campaignId,
          idempotency_key: generateIdempotencyKey("cross-fk"),
        })
        .select()
        .single();
      expect(result.error).toBeTruthy();
    });

    it("create_run vía RPC oculta (y rechaza) la campaña de otra org", async () => {
      await expect(
        ownerA.repos.createRun(ownerB.campaignId, generateIdempotencyKey("cross-rpc")),
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it("no inserta evidencia que referencia el prospecto de otra org", async () => {
      const foreignProspect = (await ownerB.repos.listProspects({ limit: 1 }))[0];
      const result = await ownerA.db
        .from("evidence")
        .insert({
          organization_id: ownerA.orgId,
          prospect_id: foreignProspect.id,
          source_url: "https://example.com/cross",
          observed_at: new Date().toISOString(),
          signal_kind: "fact",
        })
        .select()
        .single();
      expect(result.error).toBeTruthy();
    });

    it("draft_evidence con FK compuestas rechaza evidencia de otra org/prospecto", async () => {
      const prospectA = (await ownerA.repos.listProspects({ limit: 1 }))[0];
      const evidenceB = (await ownerB.repos.listEvidence(undefined, { limit: 1 }))[0];
      const res = await ownerA.db
        .from("draft_evidence")
        .insert({
          organization_id: ownerA.orgId,
          draft_id: "99999999-0000-0000-0000-000000000001",
          evidence_id: evidenceB.id,
          prospect_id: prospectA.id,
        })
        .select()
        .single();
      expect(res.error).toBeTruthy();
    });
  });

  // -------------------------------------------------------------------------
  // 7. draft_evidence: válido / inexistente / cruzado (rollback multi-op)
  // -------------------------------------------------------------------------
  describe("draft con evidencia (vínculo relacional)", () => {
    it("crea borrador con evidencia válida (mismo org+prospecto)", async () => {
      const prospect = (await ownerA.repos.listProspects({ limit: 1 }))[0];
      const evidence = await ownerA.repos.createEvidence({
        prospectId: prospect.id,
        sourceUrl: "https://example.com/evidencia-valida",
        observedAt: new Date().toISOString(),
        excerpt: "marcador sintético",
        signalKind: "fact",
        confidence: 80,
      });
      const draft = await ownerA.repos.createDraft({
        prospectId: prospect.id,
        body: "Borrador sintético de prueba.",
        evidenceIds: [evidence.id],
      });
      expect(draft.evidenceIds).toEqual([evidence.id]);

      const fetched = await ownerA.repos.getDraft(draft.id);
      expect(fetched.evidenceIds).toEqual([evidence.id]);
    });

    it("revierte todo si la evidencia no existe (rollback multi-operación)", async () => {
      const prospect = (await ownerA.repos.listProspects({ limit: 1 }))[0];
      const before = await ownerA.repos.listDrafts(prospect.id);
      await expect(
        ownerA.repos.createDraft({
          prospectId: prospect.id,
          body: "Borrador que debe revertirse.",
          evidenceIds: ["00000000-0000-0000-0000-00000000dead"],
        }),
      ).rejects.toBeInstanceOf(ConflictError);
      const after = await ownerA.repos.listDrafts(prospect.id);
      expect(after).toHaveLength(before.length);
    });

    it("revierte todo si la evidencia es de otro prospecto (mismo org)", async () => {
      const prospects = await ownerA.repos.listProspects({ limit: 2 });
      const p1 = prospects[0];
      const p2 = prospects[1];
      const evidenceP2 = await ownerA.repos.createEvidence({
        prospectId: p2.id,
        sourceUrl: "https://example.com/evidencia-p2",
        observedAt: new Date().toISOString(),
        signalKind: "fact",
        confidence: null,
        excerpt: null,
      });
      const before = await ownerA.repos.listDrafts(p1.id);
      await expect(
        ownerA.repos.createDraft({
          prospectId: p1.id,
          body: "Borrador con evidencia de otro prospecto.",
          evidenceIds: [evidenceP2.id],
        }),
      ).rejects.toBeInstanceOf(ConflictError);
      const after = await ownerA.repos.listDrafts(p1.id);
      expect(after).toHaveLength(before.length);
    });

    it("revierte todo si la evidencia es de otra organización", async () => {
      const prospectA = (await ownerA.repos.listProspects({ limit: 1 }))[0];
      const evidenceB = (await ownerB.repos.listEvidence(undefined, { limit: 1 }))[0];
      const before = await ownerA.repos.listDrafts(prospectA.id);
      await expect(
        ownerA.repos.createDraft({
          prospectId: prospectA.id,
          body: "Borrador con evidencia cruzada.",
          evidenceIds: [evidenceB.id],
        }),
      ).rejects.toBeInstanceOf(ConflictError);
      const after = await ownerA.repos.listDrafts(prospectA.id);
      expect(after).toHaveLength(before.length);
    });

    it("revierte todo con ids duplicados (PK compuesta)", async () => {
      const prospect = (await ownerA.repos.listProspects({ limit: 1 }))[0];
      const evidence = await ownerA.repos.createEvidence({
        prospectId: prospect.id,
        sourceUrl: "https://example.com/evidencia-dup",
        observedAt: new Date().toISOString(),
        signalKind: "fact",
        confidence: null,
        excerpt: null,
      });
      const before = await ownerA.repos.listDrafts(prospect.id);
      await expect(
        ownerA.repos.createDraft({
          prospectId: prospect.id,
          body: "Borrador con evidencia duplicada.",
          evidenceIds: [evidence.id, evidence.id],
        }),
      ).rejects.toBeInstanceOf(DomainError);
      const after = await ownerA.repos.listDrafts(prospect.id);
      expect(after).toHaveLength(before.length);
    });

    it("rechaza más de 50 vínculos de evidencia (límite explícito)", async () => {
      const prospect = (await ownerA.repos.listProspects({ limit: 1 }))[0];
      const many = Array.from({ length: 51 }, (_, i) => `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`);
      await expect(
        ownerA.repos.createDraft({
          prospectId: prospect.id,
          body: "Borrador con demasiada evidencia.",
          evidenceIds: many,
        }),
      ).rejects.toBeInstanceOf(ValidationError);
    });

    it("inserta TODOS los ids solicitados bajo FK (50 = límite verificable, sin segundo filtrado)", async () => {
      const prospect = (await ownerA.repos.listProspects({ limit: 1 }))[0];
      const stamp = Date.now();
      const rows = Array.from({ length: 50 }, (_, i) => ({
        organization_id: ownerA.orgId,
        prospect_id: prospect.id,
        source_url: `https://example.com/limite-${stamp}-${i}`,
        observed_at: new Date().toISOString(),
        excerpt: null,
        signal_kind: "fact",
        confidence: null,
      }));
      const ins = await ownerA.db.from("evidence").insert(rows).select("id");
      expect(ins.error).toBeNull();
      expect((ins.data ?? []).length).toBe(50);
      const ids = (ins.data ?? []).map((r: { id: string }) => r.id);

      const draft = await ownerA.repos.createDraft({
        prospectId: prospect.id,
        body: "Borrador con 50 vínculos (límite verificable).",
        evidenceIds: ids,
      });
      expect(draft.evidenceIds).toHaveLength(50);
      // La prueba real del "sin segundo filtrado": los vínculos persistidos
      // en la tabla relacional son EXACTAMENTE los solicitados.
      const fetched = await ownerA.repos.getDraft(draft.id);
      expect(new Set(fetched.evidenceIds)).toEqual(new Set(ids));
    });

    it(
      "carrera REAL con solapamiento: DELETE sin commit bloquea la FK de create_draft; COMMIT → fallo con rollback del borrador; CASCADE posterior legítima",
      { timeout: 120_000 },
      async () => {
        // Stack propio acreditado EN VIVO: el resolvedor rechaza (fallo
        // cerrado) cualquier discordancia estado/inspección ANTES de mutar y
        // devuelve el contenedor DETECTADO, no el campo sin cotejar.
        const container = ownedStackContainer(state);
        const prospect = (await ownerA.repos.listProspects({ limit: 1 }))[0];
        const body = `carrera-solape-${Date.now()}`;
        const ev = await ownerA.repos.createEvidence({
          prospectId: prospect.id,
          sourceUrl: `https://example.com/carrera-solape-${Date.now()}`,
          observedAt: new Date().toISOString(),
          excerpt: "marcador sintético exclusivo",
          signalKind: "fact",
          confidence: null,
        });

        // --- Transacción A (hijo psql del contenedor propio): DELETE de la
        // fila ficticia SIN commit → retiene el bloqueo de tupla que exige la
        // FK (FOR KEY SHARE) de cualquier vínculo nuevo hacia esa evidencia.
        const aSession = spawn(
          "docker",
          [
            "exec", "-i", container, "psql", "-X", "-t", "-A",
            "-v", "ON_ERROR_STOP=1", "-U", "amplify_admin", "-d", "amplify",
          ],
          { stdio: ["pipe", "pipe", "ignore"] },
        );
        const aStdin = aSession.stdin;
        const aStdout = aSession.stdout;
        if (!aStdin || !aStdout) {
          aSession.kill("SIGKILL");
          throw new Error("sesión psql sin tuberías");
        }
        // Errores de tubería tragados: el hijo puede cerrarse antes del finally.
        aStdin.on("error", () => {});
        aStdout.on("error", () => {});
        const aOut: string[] = [];
        let aClosed = false;
        aStdout.setEncoding("utf8");
        aStdout.on("data", (chunk: string) => aOut.push(chunk));
        aSession.on("close", () => {
          aClosed = true;
        });
        aSession.on("error", () => {
          aClosed = true;
        });
        const aText = () => aOut.join("");
        const aQuery = (sql: string) => aStdin.write(sql + "\n");

        try {
          aQuery("BEGIN;");
          aQuery("SELECT 'A_PID=' || pg_backend_pid();");
          aQuery(
            `DELETE FROM evidence WHERE id = '${ev.id}' AND organization_id = '${ownerA.orgId}' AND prospect_id = '${prospect.id}';`,
          );
          // xid de 32 bits (pg_locks.transactionid) del LOW word de txid_current.
          aQuery("SELECT 'A_XID=' || (txid_current() % 4294967296);");
          aQuery("SELECT 'A_DELETE_HELD';");

          // BARRERA 1 (timeout estricto): el DELETE está retenido sin commit.
          expect(await until(() => aText().includes("A_DELETE_HELD"), 15_000)).toBe(true);
          const aXid = Number(/A_XID=(\d+)/.exec(aText())?.[1] ?? 0);
          expect(aXid).toBeGreaterThan(0);

          // --- Llamada CONCURRENTE B: create_draft con la evidencia que A
          // borra. La RPC inserta el draft ANTES de los vínculos (contrato SQL
          // inspeccionado): el draft queda ESCRITO en la transacción de B y el
          // vínculo debe quedar BLOQUEADO en la FK.
          const b = {
            status: "pending" as "pending" | "fulfilled" | "rejected",
            error: undefined as unknown,
          };
          const bPromise = ownerA.repos
            .createDraft({ prospectId: prospect.id, body, evidenceIds: [ev.id] })
            .then(
              () => {
                b.status = "fulfilled";
              },
              (e) => {
                b.status = "rejected";
                b.error = e;
              },
            );

          // BARRERA 2 (observable, timeout estricto): hay un backend esperando
          // la transacción de A — espera NOT granted sobre su xid, visible en
          // pg_locks para CUALQUIER rol (es el mecanismo que resuelve
          // pg_blocking_pids) — y B sigue pendiente: solapamiento REAL, no
          // serial. Solo el vínculo de B puede esperar ese xid: A no retiene
          // más bloqueos y el draft de B no toca la evidencia.
          const waitingOnA = () => {
            try {
              const out = execFileSync(
                "docker",
                [
                  "exec", container, "psql", "-X", "-t", "-A",
                  "-U", "amplify_admin", "-d", "amplify",
                  "-c",
                  `SELECT count(*) FROM pg_locks WHERE locktype = 'transactionid' AND transactionid = ${aXid} AND NOT granted`,
                ],
                { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
              ).trim();
              return Number(out) >= 1 && b.status === "pending";
            } catch {
              return false;
            }
          };
          expect(
            await until(waitingOnA, 15_000, 300),
            "create_draft debe quedar bloqueado en la FK mientras A retiene el DELETE sin commit",
          ).toBe(true);

          // --- Confirma A: el borrado se hace efectivo y la FK de B ya no
          // tiene fila → B debe FALLAR, revirtiendo TAMBIÉN el draft YA
          // escrito dentro de su propia transacción (ningún borrador a medias).
          aQuery("COMMIT;");
          expect(await settlesWithin(bPromise, 20_000)).toBe(true);
          expect(b.status).toBe("rejected");
          expect(b.error).toBeInstanceOf(ConflictError);

          const after = await ownerA.repos.listDrafts(prospect.id);
          expect(after.filter((d) => d.body === body)).toHaveLength(0);
          expect(
            (await ownerA.repos.listEvidence(prospect.id)).some((e) => e.id === ev.id),
          ).toBe(false);

          // --- Caso serial preservado: baja POSTERIOR legítima (CASCADE).
          // El borrador se crea PRIMERO con vínculo íntegro comprobado; la baja
          // llega DESPUÉS y el CASCADE retira el vínculo sin tocar el borrador
          // (semántica de borrado vigente, sin cambios de contrato).
          const ev2 = await ownerA.repos.createEvidence({
            prospectId: prospect.id,
            sourceUrl: `https://example.com/carrera-solape-cascade-${Date.now()}`,
            observedAt: new Date().toISOString(),
            excerpt: "marcador sintético exclusivo",
            signalKind: "fact",
            confidence: null,
          });
          const draft = await ownerA.repos.createDraft({
            prospectId: prospect.id,
            body,
            evidenceIds: [ev2.id],
          });
          expect((await ownerA.repos.getDraft(draft.id)).evidenceIds).toContain(ev2.id);
          await ownerA.db
            .from("evidence")
            .delete()
            .eq("id", ev2.id)
            .eq("organization_id", ownerA.orgId);
          const afterCascade = await ownerA.repos.getDraft(draft.id);
          expect(afterCascade.evidenceIds).toHaveLength(0); // CASCADE legítima
          expect(afterCascade.body).toBe(body); // el borrador NO desaparece
        } finally {
          // Limpieza SIEMPRE: rollback de A (idempotente tras COMMIT), cierre
          // del hijo con espera acotada y kill de respaldo; la fila ficticia
          // solo sobrevive si A quedó en rollback (fallo previo al COMMIT).
          if (!aClosed) {
            try {
              aStdin.write("ROLLBACK;\n");
              aStdin.end();
            } catch {
              /* sesión ya cerrada */
            }
            const exited = await until(() => aClosed, 5_000);
            if (!exited) aSession.kill("SIGKILL");
          }
          try {
            await ownerA.db
              .from("evidence")
              .delete()
              .eq("id", ev.id)
              .eq("organization_id", ownerA.orgId);
          } catch {
            /* best-effort: puede no existir */
          }
        }
      },
    );
  });

  // -------------------------------------------------------------------------
  // 8. Administración de miembros (owner) con negativas
  // -------------------------------------------------------------------------
  describe("administración de miembros por owner", () => {
    it("el owner añade y quita un miembro", async () => {
      const added = await ownerA.repos.addMember(nomemId, "member");
      expect(added.userId).toBe(nomemId);
      expect(added.role).toBe("member");
      await ownerA.repos.removeMember(nomemId);
      const members = await ownerA.repos.listMembers();
      expect(members.some((m) => m.userId === nomemId)).toBe(false);
    });

    it("un miembro (no owner) no puede añadir ni quitar miembros", async () => {
      await expect(memberA.repos.addMember(nomemId, "member")).rejects.toBeInstanceOf(
        DomainError,
      );
      await expect(memberA.repos.removeMember(ownerA.userId)).rejects.toBeInstanceOf(
        DomainError,
      );
    });

    it("un usuario sin membresía no puede gestionar miembros", async () => {
      const nomemRepos = new Repositories(nomemDb, "11111111-1111-1111-1111-111111111111");
      await expect(nomemRepos.addMember(nomemId, "member")).rejects.toBeInstanceOf(
        DomainError,
      );
    });
  });

  // -------------------------------------------------------------------------
  // 9. Paginación acotada con orden estable
  // -------------------------------------------------------------------------
  describe("paginación estable", () => {
    it("página sin solapes ni huecos (orden created_at + id)", async () => {
      for (let i = 0; i < 5; i++) {
        await ownerA.repos.createProspect({
          campaignId: ownerA.campaignId,
          normalizedDomain: `page-${Date.now()}-${i}.example`,
          name: `Paginación ${i} (ficticio)`,
          website: null,
          score: null,
          scoreReasons: null,
          status: "new",
        });
      }
      const all = await ownerA.repos.listProspects({ limit: 200 });
      const page1 = await ownerA.repos.listProspects({ limit: 2, offset: 0 });
      const page2 = await ownerA.repos.listProspects({ limit: 2, offset: 2 });
      expect(page1).toHaveLength(2);
      expect(page2).toHaveLength(2);
      const ids1 = new Set(page1.map((p) => p.id));
      const ids2 = new Set(page2.map((p) => p.id));
      for (const id of ids2) expect(ids1.has(id)).toBe(false);
      expect(page1.concat(page2).map((p) => p.id)).toEqual(
        all.slice(0, 4).map((p) => p.id),
      );
    });

    it("el tamaño de página está acotado", async () => {
      const huge = await ownerA.repos.listProspects({ limit: 10000, offset: 0 });
      expect(huge.length).toBeLessThanOrEqual(200);
    });

    it("con más de 200 filas, la paginación no solapa ni pierde filas", async () => {
      const stamp = Date.now();
      const rows = Array.from({ length: 220 }, (_, i) => ({
        organization_id: ownerA.orgId,
        campaign_id: ownerA.campaignId,
        normalized_domain: `bulk-${stamp}-${i}.example`,
        name: `Bulk ${i} (ficticio)`,
        website: null,
        score: null,
        score_reasons: null,
        status: "new",
      }));
      const ins = await ownerA.db.from("prospect").insert(rows).select("id");
      expect(ins.error).toBeNull();
      expect((ins.data ?? []).length).toBe(220);

      const collected: string[] = [];
      for (let offset = 0; offset < 300; offset += 100) {
        const page = await ownerA.repos.listProspects({ limit: 100, offset });
        collected.push(...page.map((p) => p.id));
        if (page.length < 100) break;
      }
      const uniq = new Set(collected);
      expect(collected.length).toBe(uniq.size); // sin duplicados entre páginas

      const created = (ins.data ?? []).map((r: { id: string }) => r.id);
      expect(created.every((id) => uniq.has(id))).toBe(true); // sin pérdida
    });
  });

  // -------------------------------------------------------------------------
  // 10. Interrupción REAL del backend propio + reconexión con el MISMO cliente
  // -------------------------------------------------------------------------
  describe("interrupción y reconexión reales (mismo cliente)", () => {
    it("contenedor del estado DISCORDANTE → rechazo antes de mutar (cero operaciones)", async () => {
      // Entrada REAL con estado manipulado SOLO en memoria (sin tocar
      // ficheros ni secretos preexistentes): la discordancia entre el
      // contenedor declarado y la inspección viva debe rechazarse con fallo
      // cerrado ANTES de cualquier operación docker.
      const tampered: typeof state = { ...state, container: `${state.container}-discordante` };
      expect(() => ownedStackContainer(tampered)).toThrow(/no coincide|no verificada/);
      // Cero mutaciones: el stack real sigue operativo para el mismo cliente.
      const org = await ownerA.repos.getOrganization();
      expect(org.id).toBe(ownerA.orgId);
    });

    it(
      "detiene y reinicia el stack propio; el mismo cliente reopera y los datos persisten",
      { timeout: 180_000 },
      async () => {
        // Última prueba del fichero: el corte NO interfiere con otras pruebas.
        // Contenedor propio ACREDITADO en vivo (rechaza discordancia antes de
        // mutar); se opera con el nombre DETECTADO, no con el campo sin cotejar.
        const container = ownedStackContainer(state);

        const marker = `recon-real-${Date.now()}.example`;
        await ownerA.repos.createProspect({
          campaignId: ownerA.campaignId,
          normalizedDomain: marker,
          name: "Reconexión real (ficticio)",
          website: null,
          score: null,
          scoreReasons: null,
          status: "new",
        });

        // Interrupción REAL: parar el contenedor propio ACREDITADO en vivo.
        // El MISMO cliente debe fallar durante el corte.
        execFileSync("docker", ["stop", container], {
          stdio: ["ignore", "ignore", "ignore"],
        });
        await expect(ownerA.repos.getOrganization()).rejects.toThrow();

        // Reinicio REAL (mismo contenedor, mismos bindings) y espera acotada
        // de reconexión con el MISMO cliente (sin recrearlo).
        execFileSync("docker", ["start", container], {
          stdio: ["ignore", "ignore", "ignore"],
        });
        const deadline = Date.now() + 120_000;
        let reconnected = false;
        while (Date.now() < deadline && !reconnected) {
          try {
            const org = await ownerA.repos.getOrganization();
            reconnected = org.id === ownerA.orgId;
          } catch {
            await new Promise((r) => setTimeout(r, 1500));
          }
        }
        expect(reconnected).toBe(true);

        // Persistencia tras el reinicio: la fila escrita ANTES del corte
        // sigue visible para el mismo cliente (idéntico al demostrado por QA).
        const prospects = await ownerA.repos.listProspects({ limit: 200 });
        expect(prospects.some((p) => p.normalizedDomain === marker)).toBe(true);
      },
    );
  });
});
