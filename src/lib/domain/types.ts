/**
 * Tipos de dominio del MVP (REG-48).
 *
 * Se mantienen independientes de la capa de datos (PostgREST/Amplify): la capa
 * de adaptadores convierte filas de la base de datos a estos tipos. Los
 * literales de estado/rol se definen una sola vez y validan toda la entrada.
 */

export const RUN_STATUSES = [
  "queued",
  "running",
  "completed",
  "partial",
  "failed",
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const PROSPECT_STATUSES = [
  "new",
  "scored",
  "pending_review",
  "dismissed",
] as const;
export type ProspectStatus = (typeof PROSPECT_STATUSES)[number];

export const DRAFT_STATUSES = ["pending_review", "approved", "rejected"] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];

export const MEMBER_ROLES = ["owner", "member"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const SIGNAL_KINDS = ["intent", "fact"] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];

/** Marca de tiempo ISO-8601 tal y como la devuelve PostgREST. */
export type IsoTimestamp = string;

export interface Organization {
  id: string;
  name: string;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

export interface OrganizationMember {
  organizationId: string;
  userId: string;
  role: MemberRole;
  createdAt: IsoTimestamp;
}

export interface Campaign {
  id: string;
  organizationId: string;
  name: string;
  sector: string;
  market: string;
  query: string;
  maxResults: number;
  enabled: boolean;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

export interface Run {
  id: string;
  organizationId: string;
  campaignId: string;
  idempotencyKey: string;
  status: RunStatus;
  startedAt: IsoTimestamp | null;
  finishedAt: IsoTimestamp | null;
  totalFound: number | null;
  totalScored: number | null;
  costEstimate: number | null;
  errorCode: string | null;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

export interface ScoreReason {
  signal: string;
  reason: string;
}

export interface Prospect {
  id: string;
  organizationId: string;
  campaignId: string | null;
  normalizedDomain: string;
  name: string;
  website: string | null;
  score: number | null;
  scoreReasons: ScoreReason[] | null;
  scoreProvenance: "synthetic" | null;
  status: ProspectStatus;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

export interface Evidence {
  id: string;
  organizationId: string;
  prospectId: string;
  sourceUrl: string;
  observedAt: IsoTimestamp;
  excerpt: string | null;
  signalKind: SignalKind;
  confidence: number | null;
  createdAt: IsoTimestamp;
}

export interface Draft {
  id: string;
  organizationId: string;
  prospectId: string;
  body: string;
  evidenceIds: string[];
  status: DraftStatus;
  provenance: "synthetic" | null;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}
