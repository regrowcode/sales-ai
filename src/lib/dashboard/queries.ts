/**
 * REG-51 · Lecturas del dashboard sobre la Data API (sujetas a RLS).
 *
 * Cada función recibe el cliente de datos DEL USUARIO (Bearer JWT) y la
 * organización DERIVADA DE LA SESIÓN (nunca del cliente). La RLS de la base
 * es la garantía última; el filtro explícito por organización se repite como
 * defensa en profundidad y para consultas claras.
 *
 * Rendimiento:
 *  - Sin N+1: cada lista hace un número FIJO de queries por página (conteo
 *    head + filas; prospectos añaden DOS queries por página para las
 *    columnas "Borrador" y "Última evidencia"; runs, una para nombres de
 *    campaña). Nunca una query por fila.
 *  - Orden estable: prospectos por interés (puntuación DESC con NULLS LAST,
 *    desempate `created_at DESC, id DESC`); runs "más recientes"
 *    (`created_at DESC, id DESC`).
 *  - Una `page` mayor que el total devuelve lista vacía con el total real
 *    (vacío recuperable; jamás UNAVAILABLE por offset fuera de rango).
 *  - Todas las queries llevan un plazo (`AbortSignal.timeout`) para que una
 *    base lenta no cuelgue el renderizado.
 *  - Sin caché compartida: ninguna función memoíza ni usa `unstable_cache`;
 *    cada petición vuelve a leer.
 *
 * Columnas permitidas: `prospect_analysis` tiene GRANT de SELECT limitado a
 * columnas; aquí se selecciona EXACTAMENTE esa lista (un `select *` fallaría
 * con 42501). El resultado se revalida con el lector oficial de REG-50
 * (`readResult`): una fila corrupta o manipulada falla cerrado (estado de
 * error), nunca se muestra como dato válido.
 */

import {
  AVERAGE_SCORE_WINDOW,
  DETAIL_EVIDENCE_LIMIT,
  TODAY_RUNS_WINDOW,
  type AnalysisView,
  type CampaignSummary,
  type DashboardSummary,
  type EvidenceItem,
  type OfficialDraftView,
  type ProspectDetailResult,
  type ProspectListItem,
  type ProspectListResult,
  type ProspectStatusFilter,
  type RunItem,
  type RunListResult,
  type RunStatusFilter,
} from "./types";
import { RUN_STATUS_FILTERS } from "./types";
import {
  pageInfo,
  parsePageParams,
  parseProspectStatusFilter,
  parseSignals,
  sanitizeSearchTerm,
  type ResolvedPage,
} from "./core";
import type { DataClient } from "@/lib/data/client";
import { UnavailableError, toDomainError } from "@/lib/data/errors";
import { readResult } from "@/lib/analysis/dto";
import { Repositories } from "@/lib/data/repositories";
import type { ProspectStatus, RunStatus } from "@/lib/domain/types";

/** Plazo por query de lectura (ms): acota el render de cada página. */
const QUERY_DEADLINE_MS = 10_000;

/** Columnas permitidas (GRANT) de `prospect_analysis`; nunca `select *`. */
const ANALYSIS_ALLOWED_COLUMNS =
  "id,prospect_id,created_at,status,findings,score,score_reasons,score_version,provenance,draft_id,error_code" as const;

interface AnalysisAllowedRow {
  id: string;
  prospect_id: string;
  created_at: string;
  status: string;
  findings: unknown;
  score: number | null;
  score_reasons: unknown;
  score_version: string;
  provenance: string;
  draft_id: string | null;
  error_code: string | null;
}

function deadline(): AbortSignal {
  return AbortSignal.timeout(QUERY_DEADLINE_MS);
}

function requireCount(count: number | null): number {
  if (count === null) {
    throw new UnavailableError("no se pudo obtener el total del listado");
  }
  return count;
}

// ---------------------------------------------------------------------------
// Prospectos (lista + KPIs)
// ---------------------------------------------------------------------------

/**
 * Columna "Borrador" y "Última evidencia": resueltas con UNA query de
 * enriquecimiento por página usando EMBEDS con LÍMITE POR PROSPECTO de la
 * Data API (`order`/`limit` con `referencedTable`). El límite se aplica
 * DENTRO de cada prospecto (top-1), no sobre el conjunto global: una
 * distribución sesgada (un prospecto con muchísimas filas) no puede ocultar
 * las filas de otro prospecto de la misma página (regresión QA REG-51:
 * ausencia falsa). Lecturas acotadas: ≤ 1 fila por prospecto y concepto,
 * con independencia del volumen total.
 *
 * "Última evidencia" = máxima fecha OBSERVADA (`observed_at`), coherente con
 * el detalle (misma ordenación) y con el significado de la evidencia (cuándo
 * se observó el hecho), no cuándo se insertó la fila.
 */
interface ProspectEnrichmentRow {
  id: string;
  evidence: { observed_at: string }[] | null;
  official_analysis_draft: { status: string }[] | null;
}

interface ProspectEnrichment {
  draftStatus: string | null;
  latestEvidenceAt: string | null;
}

async function enrichProspectsPage(
  db: DataClient,
  organizationId: string,
  ids: string[],
): Promise<Map<string, ProspectEnrichment>> {
  const enrichment = new Map<string, ProspectEnrichment>();
  if (ids.length === 0) return enrichment;

  // El tipado generado no declara las relaciones hijo (prospect→evidence /
  // prospect→vista oficial), pero la base sí las expone por FK compuesta; el
  // resultado se tipa explícitamente aquí (forma cerrada y acotada).
  const { data, error } = await db
    .from("prospect")
    .select("id,evidence(observed_at),official_analysis_draft(status)")
    .eq("organization_id", organizationId)
    .in("id", ids)
    .order("observed_at", { ascending: false, referencedTable: "evidence" })
    .order("id", { ascending: false, referencedTable: "evidence" })
    .order("created_at", { ascending: false, referencedTable: "official_analysis_draft" })
    .order("id", { ascending: false, referencedTable: "official_analysis_draft" })
    .limit(1, { referencedTable: "evidence" })
    .limit(1, { referencedTable: "official_analysis_draft" })
    .abortSignal(deadline());
  if (error) throw toDomainError(error);

  for (const row of (data ?? []) as unknown as ProspectEnrichmentRow[]) {
    // Embed left: sin hijos llega [] (nunca oculta al padre); con límite por
    // padre, como máximo 1 fila por concepto.
    enrichment.set(row.id, {
      draftStatus: row.official_analysis_draft?.[0]?.status ?? null,
      latestEvidenceAt: row.evidence?.[0]?.observed_at ?? null,
    });
  }
  return enrichment;
}

function mapProspectListItem(
  r: {
    id: string;
    name: string;
    normalized_domain: string;
    website: string | null;
    score: number | null;
    score_provenance: string | null;
    score_reasons: unknown;
    status: string;
    created_at: string;
  },
  draftStatus: ProspectListItem["draftStatus"],
  latestEvidenceAt: string | null,
): ProspectListItem {
  return {
    id: r.id,
    name: r.name,
    normalizedDomain: r.normalized_domain,
    website: r.website,
    score: r.score,
    scoreProvenance: r.score_provenance === "synthetic" ? "synthetic" : null,
    status: r.status as ProspectStatus,
    signals: parseSignals(r.score_reasons),
    draftStatus,
    latestEvidenceAt,
    createdAt: r.created_at,
  };
}

export interface ProspectListArgs {
  page?: number | string;
  pageSize?: number | string;
  status?: ProspectStatusFilter | string;
  search?: string;
}

interface ProspectFilter {
  status: ProspectStatusFilter;
  search: string | undefined;
}

/** Constructor de la query de prospectos: select + filtros compartidos por
 * el conteo (head) y la página (range). Una sola fuente de filtros. */
function prospectFiltered<C extends string>(
  db: DataClient,
  organizationId: string,
  filter: ProspectFilter,
  columns: C,
  options: { count?: "exact"; head?: boolean } = {},
) {
  let query = db
    .from("prospect")
    .select(columns, { count: options.count, head: options.head })
    .eq("organization_id", organizationId);
  if (filter.status !== "all") query = query.eq("status", filter.status);
  if (filter.search !== undefined) {
    const pattern = `*${filter.search}*`;
    query = query.or(`name.ilike.${pattern},normalized_domain.ilike.${pattern}`);
  }
  return query;
}

/**
 * Lista paginada de prospectos, ordenada por interés (mockup 02): puntuación
 * DESC con NULLS LAST y desempate estable `created_at DESC, id DESC`.
 *
 * Sin N+1: (1) conteo exacto head, (2) filas de la página (una query; si el
 * offset queda fuera de rango se devuelve lista VACÍA con el total real —
 * nunca UNAVAILABLE), (3)+(4) UNA query acotada por página para los estados
 * de borrador oficial y la última evidencia de cada prospecto de la página.
 * `search` se sanea aquí (comodines y sintaxis de filtro eliminados).
 */
export async function listProspectsPage(
  db: DataClient,
  organizationId: string,
  args: ProspectListArgs = {},
): Promise<ProspectListResult> {
  const resolved: ResolvedPage = parsePageParams(args);
  const filter: ProspectFilter = {
    status: parseProspectStatusFilter(args.status),
    search: sanitizeSearchTerm(args.search),
  };

  // (1) Total exacto bajo los mismos filtros (head: sin filas).
  const counted = await prospectFiltered(db, organizationId, filter, "id", {
    count: "exact",
    head: true,
  }).abortSignal(deadline());
  if (counted.error) throw toDomainError(counted.error);
  const total = requireCount(counted.count);

  // (2) Página fuera de rango: vacío RECUPERABLE con el total real
  // (QA REG-51: /dashboard?page=999 no debe ser UNAVAILABLE).
  if (resolved.offset >= total) {
    return {
      items: [],
      pageInfo: pageInfo(resolved, total),
    };
  }

  const paged = await prospectFiltered(
    db,
    organizationId,
    filter,
    "id,name,normalized_domain,website,score,score_provenance,score_reasons,status,created_at",
  )
    .order("score", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(resolved.offset, resolved.offset + resolved.limit - 1)
    .abortSignal(deadline());
  if (paged.error) throw toDomainError(paged.error);
  const rows = paged.data ?? [];
  const ids = rows.map((r) => r.id);
  if (ids.length === 0) {
    return { items: [], pageInfo: pageInfo(resolved, total) };
  }

  // (3) Columnas "Borrador" y "Última evidencia": UNA query de enriquecimiento
  // con límite POR PROSPECTO (embed top-1); nunca por fila, nunca truncado
  // global (regresión QA: ausencia falsa con distribuciones sesgadas).
  const enrichment = await enrichProspectsPage(db, organizationId, ids);

  const items = rows.map((r) => {
    const extra = enrichment.get(r.id);
    return mapProspectListItem(
      r,
      (extra?.draftStatus as ProspectListItem["draftStatus"]) ?? null,
      extra?.latestEvidenceAt ?? null,
    );
  });
  return { items, pageInfo: pageInfo(resolved, total) };
}

/**
 * KPIs del dashboard. Cuatro lecturas acotadas (count/head + ventanas
 * limitadas), en paralelo; ninguna depende del número de filas de la lista.
 * `averageScore` usa la ventana documentada (la Data API no soporta
 * agregados); `estimatedCostToday` es exacto porque las ejecuciones diarias
 * están acotadas por la cuota de Hunter.
 */
export async function dashboardSummary(db: DataClient, organizationId: string): Promise<DashboardSummary> {
  const [total, pendingDrafts, scores, todayCost] = await Promise.all([
    db
      .from("prospect")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", organizationId)
      .abortSignal(deadline()),
    db
      .from("official_analysis_draft")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", organizationId)
      .eq("status", "pending_review")
      .abortSignal(deadline()),
    db
      .from("prospect")
      .select("score")
      .eq("organization_id", organizationId)
      .not("score", "is", null)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(AVERAGE_SCORE_WINDOW)
      .abortSignal(deadline()),
    db
      .from("run")
      .select("cost_estimate")
      .eq("organization_id", organizationId)
      .gte("created_at", todayStartUtcIso())
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(TODAY_RUNS_WINDOW)
      .abortSignal(deadline()),
  ]);

  if (total.error) throw toDomainError(total.error);
  if (pendingDrafts.error) throw toDomainError(pendingDrafts.error);
  if (scores.error) throw toDomainError(scores.error);
  if (todayCost.error) throw toDomainError(todayCost.error);

  const scored = (scores.data ?? [])
    .map((row) => row.score)
    .filter((score): score is number => score !== null);
  const averageScore =
    scored.length === 0
      ? null
      : Math.round(scored.reduce((sum, value) => sum + value, 0) / scored.length);

  return {
    totalProspects: requireCount(total.count),
    pendingDrafts: requireCount(pendingDrafts.count),
    averageScore,
    scoredWindow: scored.length,
    estimatedCostToday: (todayCost.data ?? []).reduce(
      (sum, row) => sum + (row.cost_estimate ?? 0),
      0,
    ),
  };
}

function todayStartUtcIso(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
}

// ---------------------------------------------------------------------------
// Ejecuciones (lista)
// ---------------------------------------------------------------------------

function mapRunItem(
  r: {
    id: string;
    campaign_id: string;
    status: string;
    started_at: string | null;
    finished_at: string | null;
    total_found: number | null;
    total_scored: number | null;
    cost_estimate: number | null;
    error_code: string | null;
    created_at: string;
  },
  campaignNames: ReadonlyMap<string, string>,
): RunItem {
  return {
    id: r.id,
    status: r.status as RunStatus,
    campaignId: r.campaign_id,
    campaignName: campaignNames.get(r.campaign_id) ?? null,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    totalFound: r.total_found,
    totalScored: r.total_scored,
    costEstimate: r.cost_estimate,
    errorCode: r.error_code,
    createdAt: r.created_at,
  };
}

/** Tope de campañas leídas para resolver nombres (defensa; MVP: pocas). */
const RUNS_CAMPAIGN_WINDOW = 100;

/**
 * Lista paginada de ejecuciones (orden "Más recientes" del mockup 03:
 * `created_at DESC, id DESC`) con el nombre de campaña resuelto en la MISMA
 * lectura (una query acotada extra, no una por fila) y filtro de estado del
 * mockup (Todas / Completadas / Con errores). Una `page` fuera de rango
 * devuelve lista vacía con el total real (vacío recuperable, nunca
 * UNAVAILABLE).
 */
export async function listRunsPage(
  db: DataClient,
  organizationId: string,
  args: { page?: number | string; pageSize?: number | string; status?: RunStatusFilter | string } = {},
): Promise<RunListResult> {
  const resolved: ResolvedPage = parsePageParams(args);
  const status = parseRunStatusFilter(args.status);

  const counted = await runsFiltered(db, organizationId, status, "id", {
    count: "exact",
    head: true,
  }).abortSignal(deadline());
  if (counted.error) throw toDomainError(counted.error);
  const total = requireCount(counted.count);

  if (resolved.offset >= total) {
    return { items: [], pageInfo: pageInfo(resolved, total) };
  }

  const [runs, campaigns] = await Promise.all([
    runsFiltered(
      db,
      organizationId,
      status,
      "id,campaign_id,status,started_at,finished_at,total_found,total_scored,cost_estimate,error_code,created_at",
    )
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(resolved.offset, resolved.offset + resolved.limit - 1)
      .abortSignal(deadline()),
    db
      .from("campaign")
      .select("id,name")
      .eq("organization_id", organizationId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(RUNS_CAMPAIGN_WINDOW)
      .abortSignal(deadline()),
  ]);
  if (runs.error) throw toDomainError(runs.error);
  if (campaigns.error) throw toDomainError(campaigns.error);

  const campaignNames = new Map((campaigns.data ?? []).map((c) => [c.id, c.name]));

  return {
    items: (runs.data ?? []).map((r) => mapRunItem(r, campaignNames)),
    pageInfo: pageInfo(resolved, total),
  };
}

/** Filtro de estado de ejecuciones (mockup 03): allowlist estricta. */
function parseRunStatusFilter(value: unknown): RunStatusFilter {
  if (typeof value === "string" && (RUN_STATUS_FILTERS as readonly string[]).includes(value)) {
    return value as RunStatusFilter;
  }
  return "all";
}

/** Constructor de la query de runs: select + filtro de estado. */
function runsFiltered<C extends string>(
  db: DataClient,
  organizationId: string,
  status: RunStatusFilter,
  columns: C,
  options: { count?: "exact"; head?: boolean } = {},
) {
  const query = db
    .from("run")
    .select(columns, { count: options.count, head: options.head })
    .eq("organization_id", organizationId);
  // Semántica REG-51 (QA): "Completadas" = completed ÚNICAMENTE;
  // "Con errores" = partial o failed (las parciales son ejecuciones no
  // completadas íntegramente). Count y filas comparten ESTE predicado.
  if (status === "completed") return query.eq("status", "completed");
  if (status === "failed") return query.in("status", ["partial", "failed"]);
  return query;
}

// ---------------------------------------------------------------------------
// Campañas (barra lateral / selector de campaña)
// ---------------------------------------------------------------------------

const CAMPAIGNS_WINDOW = 100;

export async function listCampaigns(db: DataClient, organizationId: string): Promise<CampaignSummary[]> {
  const { data, error } = await db
    .from("campaign")
    .select("id,name,sector,market,query,max_results,enabled")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(CAMPAIGNS_WINDOW)
    .abortSignal(deadline());
  if (error) throw toDomainError(error);
  return (data ?? []).map((c) => ({
    id: c.id,
    name: c.name,
    sector: c.sector,
    market: c.market,
    query: c.query,
    maxResults: c.max_results,
    enabled: c.enabled,
  }));
}

// ---------------------------------------------------------------------------
// Detalle de prospecto
// ---------------------------------------------------------------------------

/**
 * Último análisis del prospecto usando SOLO las columnas permitidas.
 * El contenido se revalida con `readResult` (REG-50): si la fila no coincide
 * con el contrato oficial (score/findings/evidencia coherentes), falla
 * cerrado con UnavailableError; jamás se devuelven hallazgos no verificados.
 */
export async function getLatestAnalysis(
  db: DataClient,
  organizationId: string,
  prospectId: string,
): Promise<AnalysisView | null> {
  const { data, error } = await db
    .from("prospect_analysis")
    .select(ANALYSIS_ALLOWED_COLUMNS)
    .eq("organization_id", organizationId)
    .eq("prospect_id", prospectId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .abortSignal(deadline());
  if (error) throw toDomainError(error);
  const row = (data ?? [])[0] as AnalysisAllowedRow | undefined;
  if (row === undefined) return null;

  const result = readResult(
    {
      analysisId: row.id,
      prospectId: row.prospect_id,
      status: row.status,
      findings: row.findings,
      scoreReasons: row.score_reasons,
      score: row.score,
      draftId: row.draft_id,
      provenance: row.provenance,
      scoreVersion: row.score_version,
      errorCode: row.error_code,
    },
    prospectId,
  );
  return { ...result, createdAt: row.created_at };
}

/** Último borrador OFICIAL del prospecto (vista, no tabla legacy). */
export async function getOfficialDraft(
  db: DataClient,
  organizationId: string,
  prospectId: string,
): Promise<OfficialDraftView | null> {
  const { data, error } = await db
    .from("official_analysis_draft")
    .select("id,prospect_id,body,status,provenance,created_at,updated_at")
    .eq("organization_id", organizationId)
    .eq("prospect_id", prospectId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .abortSignal(deadline());
  if (error) throw toDomainError(error);
  const row = (data ?? [])[0];
  if (row === undefined) return null;

  const { data: links, error: linksError } = await db
    .from("draft_evidence")
    .select("evidence_id")
    .eq("organization_id", organizationId)
    .eq("draft_id", row.id)
    .abortSignal(deadline());
  if (linksError) throw toDomainError(linksError);

  return {
    draftId: row.id,
    prospectId: row.prospect_id,
    body: row.body,
    status: row.status as OfficialDraftView["status"],
    // La vista oficial SOLO expone filas con provenance synthetic (migración
    // REG-50); el valor es estructural, no un dato arbitrario de la fila.
    provenance: "synthetic",
    evidenceIds: (links ?? []).map((l) => l.evidence_id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapEvidenceItem(r: {
  id: string;
  source_url: string;
  observed_at: string;
  excerpt: string | null;
  signal_kind: string;
  confidence: number | null;
  created_at: string;
}): EvidenceItem {
  return {
    id: r.id,
    sourceUrl: r.source_url,
    observedAt: r.observed_at,
    excerpt: r.excerpt,
    signalKind: r.signal_kind as EvidenceItem["signalKind"],
    confidence: r.confidence,
    createdAt: r.created_at,
  };
}

/**
 * Detalle completo del prospecto. Lanza NotFoundError (genérico, IDOR-safe)
 * si el prospecto no existe o pertenece a otra organización; la RLS oculta
 * la fila en ese caso. Tres lecturas paralelas tras el prospecto: análisis,
 * borrador oficial y fuentes (filas + count en una query).
 */
export async function getProspectDetail(
  db: DataClient,
  organizationId: string,
  prospectId: string,
): Promise<ProspectDetailResult> {
  const repos = new Repositories(db, organizationId);
  const prospect = await repos.getProspect(prospectId);

  const [analysis, officialDraft, evidencePage] = await Promise.all([
    getLatestAnalysis(db, organizationId, prospectId),
    getOfficialDraft(db, organizationId, prospectId),
    db
      .from("evidence")
      .select("id,source_url,observed_at,excerpt,signal_kind,confidence,created_at", {
        count: "exact",
      })
      .eq("organization_id", organizationId)
      .eq("prospect_id", prospectId)
      // Fecha OBSERVADA descendente: la primera fuente del detalle ES la
      // "última evidencia" que muestra la columna de la lista (consistencia).
      .order("observed_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(DETAIL_EVIDENCE_LIMIT)
      .abortSignal(deadline()),
  ]);
  if (evidencePage.error) throw toDomainError(evidencePage.error);

  return {
    prospect,
    analysis,
    officialDraft,
    evidence: {
      items: (evidencePage.data ?? []).map(mapEvidenceItem),
      total: requireCount(evidencePage.count),
    },
  };
}
