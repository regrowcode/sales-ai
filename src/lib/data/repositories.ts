/**
 * Repositorios de acceso a datos (adaptador sobre la Data API).
 *
 * Cada operación se acota a la organización derivada en la sesión (nunca a un
 * id de organización enviado por el cliente). La RLS de la base es la última
 * línea de defensa; aquí se repite el acotado para consultas claras y
 * comprobables. Las listas se paginan con orden estable (created_at + id).
 */

import type {
  Campaign,
  Draft,
  Evidence,
  Organization,
  OrganizationMember,
  Prospect,
  Run,
  MemberRole,
  RunStatus,
} from "@/lib/domain/types";
import { validateEvidenceIds, validateIdempotencyKey } from "@/lib/domain/validation";
import type { Database, Json } from "./database.types";
import type { DataClient } from "./client";
import { ConflictError, ForbiddenError, NotFoundError, RateLimitedError, toDomainError } from "./errors";
import { signHunterRequest } from "./hunter-authority";

type DbTables = Database["public"]["Tables"];

type CampaignRow = DbTables["campaign"]["Row"];
type RunRow = DbTables["run"]["Row"];
type ProspectRow = DbTables["prospect"]["Row"];
type EvidenceRow = DbTables["evidence"]["Row"];
type DraftRow = DbTables["draft"]["Row"];
type OrganizationRow = DbTables["organization"]["Row"];
type MemberRow = DbTables["organization_member"]["Row"];

export interface Page {
  limit: number;
  offset: number;
}

const DEFAULT_PAGE: Page = { limit: 50, offset: 0 };
const MAX_PAGE_SIZE = 200;

function clampPage(page: Partial<Page> = {}): Page {
  const limit = Math.min(Math.max(1, page.limit ?? DEFAULT_PAGE.limit), MAX_PAGE_SIZE);
  const offset = Math.max(0, page.offset ?? 0);
  return { limit, offset };
}

// ---------------------------------------------------------------------------
// Mapeos fila (snake_case) -> dominio (camelCase)
// ---------------------------------------------------------------------------

function mapOrganization(r: OrganizationRow): Organization {
  return { id: r.id, name: r.name, createdAt: r.created_at, updatedAt: r.updated_at };
}

function mapMember(r: MemberRow): OrganizationMember {
  return {
    organizationId: r.organization_id,
    userId: r.user_id,
    role: r.role as MemberRole,
    createdAt: r.created_at,
  };
}

function mapCampaign(r: CampaignRow): Campaign {
  return {
    id: r.id,
    organizationId: r.organization_id,
    name: r.name,
    sector: r.sector,
    market: r.market,
    query: r.query,
    maxResults: r.max_results,
    enabled: r.enabled,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapRun(r: RunRow): Run {
  return {
    id: r.id,
    organizationId: r.organization_id,
    campaignId: r.campaign_id,
    idempotencyKey: r.idempotency_key,
    status: r.status as RunStatus,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    totalFound: r.total_found,
    totalScored: r.total_scored,
    costEstimate: r.cost_estimate,
    errorCode: r.error_code,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapProspect(r: ProspectRow): Prospect {
  return {
    id: r.id,
    organizationId: r.organization_id,
    campaignId: r.campaign_id,
    normalizedDomain: r.normalized_domain,
    name: r.name,
    website: r.website,
    score: r.score,
    scoreReasons: (r.score_reasons as Prospect["scoreReasons"]) ?? null,
    scoreProvenance: r.score_provenance === "synthetic" ? "synthetic" : null,
    status: r.status as Prospect["status"],
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapEvidence(r: EvidenceRow): Evidence {
  return {
    id: r.id,
    organizationId: r.organization_id,
    prospectId: r.prospect_id,
    sourceUrl: r.source_url,
    observedAt: r.observed_at,
    excerpt: r.excerpt,
    signalKind: r.signal_kind as Evidence["signalKind"],
    confidence: r.confidence,
    createdAt: r.created_at,
  };
}

function mapDraft(r: DraftRow, evidenceIds: string[] = []): Draft {
  return {
    id: r.id,
    organizationId: r.organization_id,
    prospectId: r.prospect_id,
    body: r.body,
    evidenceIds,
    status: r.status as Draft["status"],
    provenance: r.provenance === "synthetic" ? "synthetic" : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function requireOne<T>(data: T | null, resource: string): T {
  if (data === null) {
    throw new NotFoundError(`${resource} no encontrado o inaccesible`);
  }
  return data;
}

// ---------------------------------------------------------------------------
// Repositorio (instancia acotada a una organización)
// ---------------------------------------------------------------------------

export class Repositories {
  constructor(
    private readonly db: DataClient,
    readonly organizationId: string,
    private readonly sessionUserId?: string,
  ) {}

  // -- organization ---------------------------------------------------------

  async getOrganization(): Promise<Organization> {
    const { data, error } = await this.db
      .from("organization")
      .select("*")
      .eq("id", this.organizationId)
      .single();
    if (error) throw toDomainError(error);
    return mapOrganization(requireOne(data, "organization"));
  }

  // -- members --------------------------------------------------------------

  async listMembers(): Promise<OrganizationMember[]> {
    const { data, error } = await this.db
      .from("organization_member")
      .select("*")
      .eq("organization_id", this.organizationId)
      .order("created_at", { ascending: true })
      .order("user_id", { ascending: true });
    if (error) throw toDomainError(error);
    return (data ?? []).map(mapMember);
  }

  /** Añade un miembro (solo owner; la RLS y el contrato lo garantizan). */
  async addMember(userId: string, role: MemberRole): Promise<OrganizationMember> {
    const { data, error } = await this.db
      .from("organization_member")
      .insert({ organization_id: this.organizationId, user_id: userId, role })
      .select()
      .single();
    if (error) throw toDomainError(error);
    return mapMember(requireOne(data, "organization_member"));
  }

  /** Quita un miembro (solo owner; lanza si no se pudo eliminar). */
  async removeMember(userId: string): Promise<void> {
    const { data, error } = await this.db
      .from("organization_member")
      .delete()
      .eq("organization_id", this.organizationId)
      .eq("user_id", userId)
      .select();
    if (error) throw toDomainError(error);
    if ((data ?? []).length === 0) {
      throw new ForbiddenError("sin permiso para quitar ese miembro");
    }
  }

  // -- campaigns ------------------------------------------------------------

  async listCampaigns(page: Partial<Page> = {}): Promise<Campaign[]> {
    const { limit, offset } = clampPage(page);
    const { data, error } = await this.db
      .from("campaign")
      .select("*")
      .eq("organization_id", this.organizationId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(offset, offset + limit - 1);
    if (error) throw toDomainError(error);
    return (data ?? []).map(mapCampaign);
  }

  async getCampaign(id: string): Promise<Campaign> {
    const { data, error } = await this.db
      .from("campaign")
      .select("*")
      .eq("id", id)
      .eq("organization_id", this.organizationId)
      .single();
    if (error) throw toDomainError(error);
    return mapCampaign(requireOne(data, "campaign"));
  }

  async createCampaign(input: CampaignInputDto): Promise<Campaign> {
    const { data, error } = await this.db
      .from("campaign")
      .insert({
        organization_id: this.organizationId,
        name: input.name,
        sector: input.sector,
        market: input.market,
        query: input.query,
        max_results: input.maxResults,
        enabled: input.enabled,
      })
      .select()
      .single();
    if (error) throw toDomainError(error);
    return mapCampaign(requireOne(data, "campaign"));
  }

  // -- runs ----------------------------------------------------------------

  async listRuns(page: Partial<Page> = {}): Promise<Run[]> {
    const { limit, offset } = clampPage(page);
    const { data, error } = await this.db
      .from("run")
      .select("*")
      .eq("organization_id", this.organizationId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(offset, offset + limit - 1);
    if (error) throw toDomainError(error);
    return (data ?? []).map(mapRun);
  }

  async getRun(id: string): Promise<Run> {
    const { data, error } = await this.db
      .from("run")
      .select("*")
      .eq("id", id)
      .eq("organization_id", this.organizationId)
      .single();
    if (error) throw toDomainError(error);
    return mapRun(requireOne(data, "run"));
  }

  /**
   * Crea una ejecución de forma idempotente y con una sola ejecución activa
   * GLOBAL. La organización se deriva en la RPC `create_run`; la misma clave
   * en otra campaña es conflicto.
   */
  async createRun(campaignId: string, idempotencyKey: string): Promise<Run> {
    const key = validateIdempotencyKey(idempotencyKey);
    const { data, error } = await this.db.rpc("create_run", {
      p_campaign_id: campaignId,
      p_idempotency_key: key,
    });
    if (error) throw toDomainError(error);
    return mapRun(requireOne(data as RunRow | null, "run"));
  }

  /** Auth, idempotency, quota and global claim in the same transaction. */
  async startHunter(campaignId: string, idempotencyKey: string, claimToken: string): Promise<
    { run: Run; query: string; maxResults: number } | { run: Run; query: null; maxResults: null }
  > {
    const organizationId = this.organizationId.toLowerCase();
    const campaign = campaignId.toLowerCase();
    const token = claimToken.toLowerCase();
    const key = validateIdempotencyKey(idempotencyKey);
    const { data, error } = await this.db.rpc("start_hunter", {
      p_organization_id: organizationId,
      p_campaign_id: campaign,
      p_idempotency_key: key,
      p_claim_token: token,
      ...signHunterRequest(this.sessionUserId, ["start", organizationId, campaign, token, key]),
    }).abortSignal(AbortSignal.timeout(5_000));
    if (error) throw toDomainError(error);
    const claim = requireOne(data as (
      { run: RunRow; query: string; maxResults: number } |
      { run: RunRow; query: null; maxResults: null } |
      { quotaExhausted: true } | { legacyKeyConflict: true }
    ) | null, "run");
    if ("quotaExhausted" in claim) throw new RateLimitedError();
    if ("legacyKeyConflict" in claim) {
      throw new ConflictError("la clave de idempotencia pertenece a una ejecución ajena a Hunter");
    }
    return { ...claim, run: mapRun(claim.run) };
  }

  /** One scoped batch using the private claim: dedup, evidence, terminal state. */
  async finishHunter(runId: string, claimToken: string, results: Json[], errorCode: string | null): Promise<Run> {
    const organizationId = this.organizationId.toLowerCase();
    const run = runId.toLowerCase();
    const token = claimToken.toLowerCase();
    const payload = JSON.stringify(results);
    const { data, error } = await this.db.rpc("finish_hunter", {
      p_organization_id: organizationId,
      p_run_id: run,
      p_claim_token: token,
      p_results: payload,
      p_error_code: errorCode,
      ...signHunterRequest(this.sessionUserId, ["finish", organizationId, run, token, errorCode ?? "-", payload]),
    }).abortSignal(AbortSignal.timeout(5_000));
    if (error) throw toDomainError(error);
    return mapRun(requireOne(data as RunRow | null, "run"));
  }

  /**
   * Transición atómica de estado (compare-and-swap): solo aplica si está en
   * `from`. El contrato de la base impone la máquina de estados y los campos
   * inmutables.
   */
  async transitionRun(id: string, from: RunStatus, to: RunStatus): Promise<Run> {
    const { data, error } = await this.db
      .from("run")
      .update({ status: to })
      .eq("id", id)
      .eq("organization_id", this.organizationId)
      .eq("status", from)
      .select()
      .single();
    if (error) {
      if (error.code === "PGRST116") {
        throw new ConflictError(
          `transición "${from}" → "${to}" no aplica (estado actual distinto)`,
        );
      }
      throw toDomainError(error);
    }
    return mapRun(requireOne(data as RunRow | null, "run"));
  }

  /** Finaliza una ejecución activa (running → terminal) con sus resultados. */
  async finalizeRun(
    id: string,
    to: "completed" | "partial" | "failed",
    result: RunResultDto = {},
  ): Promise<Run> {
    const { data, error } = await this.db
      .from("run")
      .update({
        status: to,
        total_found: result.totalFound ?? null,
        total_scored: result.totalScored ?? null,
        cost_estimate: result.costEstimate ?? null,
        error_code: result.errorCode ?? null,
      })
      .eq("id", id)
      .eq("organization_id", this.organizationId)
      .eq("status", "running")
      .select()
      .single();
    if (error) {
      if (error.code === "PGRST116") {
        throw new ConflictError("la ejecución no está en estado running");
      }
      throw toDomainError(error);
    }
    return mapRun(requireOne(data as RunRow | null, "run"));
  }

  // -- prospects ------------------------------------------------------------

  async listProspects(page: Partial<Page> = {}): Promise<Prospect[]> {
    const { limit, offset } = clampPage(page);
    const { data, error } = await this.db
      .from("prospect")
      .select("*")
      .eq("organization_id", this.organizationId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(offset, offset + limit - 1);
    if (error) throw toDomainError(error);
    return (data ?? []).map(mapProspect);
  }

  async getProspect(id: string): Promise<Prospect> {
    const { data, error } = await this.db
      .from("prospect")
      .select("*")
      .eq("id", id)
      .eq("organization_id", this.organizationId)
      .single();
    if (error) throw toDomainError(error);
    return mapProspect(requireOne(data, "prospect"));
  }

  /**
   * Inserta un prospecto con deduplicación por (organización, dominio
   * normalizado). Si ya existe, devuelve el existente.
   */
  async createProspect(input: ProspectInputDto): Promise<Prospect> {
    const { data, error } = await this.db
      .from("prospect")
      .insert({
        organization_id: this.organizationId,
        campaign_id: input.campaignId ?? null,
        normalized_domain: input.normalizedDomain,
        name: input.name,
        website: input.website,
        score: input.score,
        score_reasons: input.scoreReasons as Database["public"]["Tables"]["prospect"]["Insert"]["score_reasons"],
        status: input.status,
      })
      .select()
      .single();
    if (!error) return mapProspect(requireOne(data as ProspectRow | null, "prospect"));

    const domain = toDomainError(error);
    if (domain.code === "CONFLICT") {
      const existing = await this.db
        .from("prospect")
        .select("*")
        .eq("organization_id", this.organizationId)
        .eq("normalized_domain", input.normalizedDomain)
        .single();
      if (existing.error) throw toDomainError(existing.error);
      if (existing.data) return mapProspect(existing.data as ProspectRow);
    }
    throw domain;
  }

  // -- evidence -------------------------------------------------------------

  async listEvidence(prospectId?: string, page: Partial<Page> = {}): Promise<Evidence[]> {
    const { limit, offset } = clampPage(page);
    let query = this.db
      .from("evidence")
      .select("*")
      .eq("organization_id", this.organizationId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(offset, offset + limit - 1);
    if (prospectId) query = query.eq("prospect_id", prospectId);
    const { data, error } = await query;
    if (error) throw toDomainError(error);
    return (data ?? []).map(mapEvidence);
  }

  async createEvidence(input: EvidenceInputDto): Promise<Evidence> {
    const { data, error } = await this.db
      .from("evidence")
      .insert({
        organization_id: this.organizationId,
        prospect_id: input.prospectId,
        source_url: input.sourceUrl,
        observed_at: input.observedAt,
        excerpt: input.excerpt ?? null,
        signal_kind: input.signalKind,
        confidence: input.confidence ?? null,
      })
      .select()
      .single();
    if (error) throw toDomainError(error);
    return mapEvidence(requireOne(data as EvidenceRow | null, "evidence"));
  }

  // -- drafts ---------------------------------------------------------------

  async listDrafts(prospectId?: string, page: Partial<Page> = {}): Promise<Draft[]> {
    return this.listDraftSource(false, prospectId, page);
  }

  async listAnalysisDrafts(prospectId?: string, page: Partial<Page> = {}): Promise<Draft[]> {
    return this.listDraftSource(true, prospectId, page);
  }

  private async listDraftSource(official: boolean, prospectId: string | undefined, page: Partial<Page>): Promise<Draft[]> {
    const { limit, offset } = clampPage(page);
    const source = official ? this.db.from("official_analysis_draft").select("*")
      : this.db.from("draft").select("*").is("provenance", null);
    let query = source
      .eq("organization_id", this.organizationId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(offset, offset + limit - 1);
    if (prospectId) query = query.eq("prospect_id", prospectId);
    const { data, error } = await query;
    if (error) throw toDomainError(error);

    const drafts = (data ?? []).map((r) => mapDraft(r));
    await this.attachEvidenceLinks(drafts);
    return drafts;
  }

  async getDraft(id: string): Promise<Draft> {
    return this.getDraftFromSource(id, false);
  }

  async getAnalysisDraft(id: string): Promise<Draft> {
    return this.getDraftFromSource(id, true);
  }

  private async getDraftFromSource(id: string, official: boolean): Promise<Draft> {
    const source = official ? this.db.from("official_analysis_draft").select("*")
      : this.db.from("draft").select("*").is("provenance", null);
    const { data, error } = await source
      .eq("id", id)
      .eq("organization_id", this.organizationId)
      .single();
    if (error) throw toDomainError(error);
    const draft = mapDraft(requireOne(data as DraftRow | null, "draft"));
    await this.attachEvidenceLinks([draft]);
    return draft;
  }

  /**
   * Crea borrador + vínculos de evidencia en UNA transacción (RPC
   * `create_draft`). Si cualquier evidencia es inexistente o de otra
   * org/prospecto, la operación entera se revierte.
   */
  async createDraft(input: DraftInputDto): Promise<Draft> {
    const evidenceIds = validateEvidenceIds(input.evidenceIds);
    const { data, error } = await this.db.rpc("create_draft", {
      p_prospect_id: input.prospectId,
      p_body: input.body,
      p_evidence_ids: evidenceIds,
    });
    if (error) throw toDomainError(error);
    return mapDraft(requireOne(data as DraftRow | null, "draft"), evidenceIds);
  }

  /** Resuelve los vínculos de evidencia de un lote de borradores (1 consulta). */
  private async attachEvidenceLinks(drafts: Draft[]): Promise<void> {
    const ids = drafts.map((d) => d.id);
    if (ids.length === 0) return;
    const { data, error } = await this.db
      .from("draft_evidence")
      .select("draft_id, evidence_id")
      .eq("organization_id", this.organizationId)
      .in("draft_id", ids);
    if (error) throw toDomainError(error);
    const byDraft = new Map<string, string[]>();
    for (const link of data ?? []) {
      const arr = byDraft.get(link.draft_id) ?? [];
      arr.push(link.evidence_id);
      byDraft.set(link.draft_id, arr);
    }
    for (const draft of drafts) {
      draft.evidenceIds = byDraft.get(draft.id) ?? [];
    }
  }
}

// ---------------------------------------------------------------------------
// DTOs de entrada (validados en la capa de dominio antes de llegar aquí)
// ---------------------------------------------------------------------------

export interface CampaignInputDto {
  name: string;
  sector: string;
  market: string;
  query: string;
  maxResults: number;
  enabled: boolean;
}

export interface ProspectInputDto {
  campaignId: string | null;
  normalizedDomain: string;
  name: string;
  website: string | null;
  score: number | null;
  scoreReasons: unknown[] | null;
  status: string;
}

export interface EvidenceInputDto {
  prospectId: string;
  sourceUrl: string;
  observedAt: string;
  excerpt: string | null;
  signalKind: string;
  confidence: number | null;
}

export interface DraftInputDto {
  prospectId: string;
  body: string;
  evidenceIds: string[];
}

export interface RunResultDto {
  totalFound?: number | null;
  totalScored?: number | null;
  costEstimate?: number | null;
  errorCode?: string | null;
}
