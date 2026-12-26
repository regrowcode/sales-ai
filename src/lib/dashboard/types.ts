/**
 * REG-51 · Contrato compartido del dashboard (backend ↔ frontend).
 *
 * Este módulo es la ÚNICA superficie de tipos que el frontend debe importar
 * del backend: es deliberadamente puro (solo tipos y constantes, sin imports
 * de servidor, sin `node:` builtins) para poder usarse en componentes
 * cliente. Los datos los sirven las Server Components vía
 * `@/lib/dashboard/server` y los muta el frontend con las Server Actions de
 * `@/lib/dashboard/actions`.
 *
 * Reglas del contrato aprobado (Linear REG-51):
 *  - Rutas privadas: `/acceso`, `/dashboard`, `/dashboard/prospectos/[id]`.
 *  - Lecturas con Server Components: listas paginadas estables
 *    (`created_at DESC, id DESC`) y SIN N+1; el último análisis solo con las
 *    columnas permitidas por la base; borradores oficiales
 *    (`official_analysis_draft`), nunca texto libre como fuente de verdad.
 *  - Server Actions: `runProspectSearch`, `analyzeProspect`, `reviewDraft`
 *    (la revisión de borradores es SOLO para el owner), más `signIn`/
 *    `signOut` para `/acceso`.
 *  - `score: null` significa "pendiente": sin evidencia suficiente NO se
 *    puntúa. Hecho ≠ hipótesis: cada hallazgo lleva su cita (URL, fecha y
 *    extracto textual).
 *  - Copia manual del borrador; NINGUNA acción envía mensajes.
 *  - El scheduler NO está cableado: no hay ejecución programada en este
 *    contrato (permanece apagado hasta autorización expresa).
 *
 * Errores: las acciones devuelven `ActionResult` serializable. Los errores de
 * acceso son genéricos (no revelan si el recurso existe ni detalles internos);
 * nunca se exponen stack traces ni mensajes crudos del proveedor de datos.
 */

import type { Finding } from "@/lib/analysis/rules";
import type {
  DraftStatus,
  MemberRole,
  Prospect,
  ProspectStatus,
  RunStatus,
  SignalKind,
} from "@/lib/domain/types";

// Re-exportación única para el frontend (tipos puros del dominio).
export type {
  DraftStatus,
  Finding,
  MemberRole,
  Prospect,
  ProspectStatus,
  RunStatus,
  SignalKind,
};

/** Señales oficiales acreditadas por un prospecto (columna "Señales"). */
export interface ProspectSignals {
  intent: boolean;
  fit: boolean;
  contact: boolean;
}

// ---------------------------------------------------------------------------
// Sesión / visor
// ---------------------------------------------------------------------------

/** Datos de presentación del usuario autenticado (serializable al cliente). */
export interface ViewerSummary {
  userId: string;
  email: string | null;
  name: string | null;
  organizationId: string;
  organizationName: string;
  role: MemberRole;
}

// ---------------------------------------------------------------------------
// Paginación estable
// ---------------------------------------------------------------------------

export const DASHBOARD_PAGE_DEFAULT = 1;
export const DASHBOARD_PAGE_SIZE_DEFAULT = 20;
export const DASHBOARD_PAGE_SIZE_MAX = 100;
/** Tope defensivo: evita offsets absurdos (`page` llega del cliente). */
export const DASHBOARD_PAGE_MAX = 10_000;

export interface PageInfo {
  page: number;
  pageSize: number;
  /** Total real bajo los filtros actuales (count exacto de la base). */
  total: number;
  pageCount: number;
  hasPrev: boolean;
  hasNext: boolean;
}

// ---------------------------------------------------------------------------
// /dashboard · Prospectos
// ---------------------------------------------------------------------------

export const PROSPECT_STATUS_FILTERS = [
  "all",
  "new",
  "scored",
  "pending_review",
  "dismissed",
] as const;
export type ProspectStatusFilter = (typeof PROSPECT_STATUS_FILTERS)[number];

/**
 * Parámetros de la lista: acepta strings de `searchParams` sin normalizar
 * (el backend los valida y acota; valores inválidos caen en los defaults).
 * `search` busca por nombre o dominio; se sanea antes de llegar a la base.
 *
 * ORDEN (mockup 02 "ordenadas por interés"): puntuación DESC con NULLS LAST
 * (los pendientes sin puntuar van al final), desempate estable
 * `created_at DESC, id DESC` — la paginación sigue siendo estable.
 *
 * Una `page` mayor que el número de páginas NO es error: devuelve lista
 * vacía con el `total` real (vacío recuperable, nunca UNAVAILABLE).
 */
export interface ProspectListQuery {
  page?: number | string;
  pageSize?: number | string;
  status?: ProspectStatusFilter | string;
  search?: string;
}

export interface ProspectListItem {
  id: string;
  name: string;
  normalizedDomain: string;
  website: string | null;
  /** `null` = pendiente (sin evidencia suficiente); nunca 0 por defecto. */
  score: number | null;
  scoreProvenance: "synthetic" | null;
  status: ProspectStatus;
  /**
   * Columna "Señales" (mockup 02): qué señales oficiales acredita el
   * prospecto (intención / encaje / vía de contacto). Derivado del mismo
   * `score_reasons` de la fila: sin consultas extra por prospecto.
   */
  signals: ProspectSignals;
  /**
   * Columna "Borrador": estado del último borrador OFICIAL del prospecto, o
   * `null` cuando no tiene (se muestra "—"). Resuelto con UNA query acotada
   * por página, no por fila.
   */
  draftStatus: DraftStatus | null;
  /**
   * Columna "Última evidencia": máxima fecha OBSERVADA (`observed_at`) de
   * las evidencias del prospecto — coherente con el detalle (misma
   * ordenación) y con el significado del dato (cuándo se observó el hecho).
   * `null` si no tiene evidencias. UNA query por página con límite POR
   * PROSPECTO (embed top-1): una distribución sesgada nunca oculta las
   * filas de otro prospecto.
   */
  latestEvidenceAt: string | null;
  createdAt: string;
}

export interface ProspectListResult {
  items: ProspectListItem[];
  pageInfo: PageInfo;
}

/**
 * KPIs del dashboard. `averageScore` es la media exacta sobre los últimos
 * `AVERAGE_SCORE_WINDOW` prospectos puntuados (la Data API local no soporta
 * agregados; la ventana mantiene la consulta acotada y estable).
 * `estimatedCostToday` suma `cost_estimate` de las ejecuciones creadas hoy
 * (UTC); con los proveedores de fixtures REG-49 el coste real es siempre 0.
 */
export const AVERAGE_SCORE_WINDOW = 200;
export const TODAY_RUNS_WINDOW = 100;

export interface DashboardSummary {
  totalProspects: number;
  /** Borradores oficiales pendientes de revisión (vista oficial, no legacy). */
  pendingDrafts: number;
  averageScore: number | null;
  /** Número de filas puntuadas consideradas por `averageScore`. */
  scoredWindow: number;
  estimatedCostToday: number;
}

// ---------------------------------------------------------------------------
// /dashboard · Ejecuciones
// ---------------------------------------------------------------------------

/** Filtros de estado del mockup 03: Todas / Completadas / Con errores. */
export const RUN_STATUS_FILTERS = ["all", "completed", "failed"] as const;
export type RunStatusFilter = (typeof RUN_STATUS_FILTERS)[number];

export interface RunListQuery {
  page?: number | string;
  pageSize?: number | string;
  /**
   * Semántica REG-51 (QA): `completed` = ejecuciones completadas
   * ÚNICAMENTE; `failed` = parciales O fallidas (una parcial es una
   * ejecución no completada íntegramente); `all` (default) sin filtro,
   * incluidas en curso/en cola. Valores inválidos caen en `all`. El conteo
   * y las filas usan exactamente el mismo predicado. Una `page` fuera de
   * rango devuelve lista vacía con el `total` real (nunca UNAVAILABLE).
   */
  status?: RunStatusFilter | string;
}

export interface RunItem {
  id: string;
  status: RunStatus;
  campaignId: string;
  /** Nombre de la campaña resuelto en la misma lectura (sin N+1). */
  campaignName: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  totalFound: number | null;
  totalScored: number | null;
  costEstimate: number | null;
  errorCode: string | null;
  createdAt: string;
}

export interface RunListResult {
  items: RunItem[];
  pageInfo: PageInfo;
}

/** Campaña para la barra lateral y el selector de "Iniciar búsqueda". */
export interface CampaignSummary {
  id: string;
  name: string;
  sector: string;
  market: string;
  query: string;
  maxResults: number;
  enabled: boolean;
}

// ---------------------------------------------------------------------------
// /dashboard/prospectos/[id] · Detalle
// ---------------------------------------------------------------------------

/** Razón de puntuación del análisis oficial (explicable, con evidencia). */
export interface AnalysisScoreReason {
  signal: string;
  reason: string;
  points: number;
  evidenceId: string;
}

/** Último análisis del prospecto (columnas permitidas por la base). */
export interface AnalysisView {
  analysisId: string;
  status: "running" | "failed" | "insufficient_evidence" | "scored";
  createdAt: string;
  score: number | null;
  scoreReasons: AnalysisScoreReason[];
  /** Hechos con cita e hipótesis marcadas; nunca afirmaciones sin fuente. */
  findings: Finding[];
  draftId: string | null;
  provenance: "synthetic";
  scoreVersion: string;
  errorCode: string | null;
}

/** Borrador OFICIAL del análisis (vista `official_analysis_draft`). */
export interface OfficialDraftView {
  draftId: string;
  prospectId: string;
  body: string;
  status: DraftStatus;
  provenance: "synthetic";
  evidenceIds: string[];
  createdAt: string;
  /** Cambia con la revisión (aprobado/descartado) para la nota de estado. */
  updatedAt: string;
}

export interface EvidenceItem {
  id: string;
  sourceUrl: string;
  observedAt: string;
  excerpt: string | null;
  signalKind: SignalKind;
  confidence: number | null;
  createdAt: string;
}

/** Tope de fuentes mostradas en el detalle (la lectura sigue siendo 1 query). */
export const DETAIL_EVIDENCE_LIMIT = 50;

export interface ProspectDetailResult {
  prospect: Prospect;
  /** `null` cuando el prospecto aún no tiene análisis (estado "pendiente"). */
  analysis: AnalysisView | null;
  /** Último borrador oficial del prospecto, o `null` si no existe. */
  officialDraft: OfficialDraftView | null;
  evidence: {
    items: EvidenceItem[];
    /** Total real de fuentes del prospecto (aunque se muestren menos). */
    total: number;
  };
}

// ---------------------------------------------------------------------------
// Server Actions (acciones)
// ---------------------------------------------------------------------------

export interface LoginInput {
  email: string;
  password: string;
  /**
   * Aceptado por compatibilidad de contrato con el formulario de `/acceso`.
   * El TTL real lo fija el JWT del auth y la cookie lo deriva de su `exp`:
   * `remember` no alarga un token ya emitido (sesión corta por diseño).
   */
  remember?: boolean;
}

export interface LoginOutput {
  userId: string;
  email: string | null;
  name: string | null;
  /** Destino tras autenticar; el frontend decide si redirige. */
  redirectTo: "/dashboard";
}

/**
 * Ejecutar la búsqueda con los fixtures de REG-49 (cero consumo externo).
 * `idempotencyKey` la genera el llamador (p. ej. `crypto.randomUUID()`) y DEBE
 * reutilizarse entre reintentos del mismo intento para no duplicar ejecuciones.
 */
export interface RunProspectSearchInput {
  campaignId: string;
  idempotencyKey: string;
}

export interface RunSummary {
  runId: string;
  status: RunStatus;
  totalFound: number | null;
  totalScored: number | null;
  costEstimate: number | null;
  errorCode: string | null;
}

/** Analizar un prospecto con los fixtures de REG-50 (cero consumo externo). */
export interface AnalyzeProspectInput {
  prospectId: string;
  idempotencyKey: string;
}

/** Resultado completo del análisis (mismo contrato que la vista de detalle). */
export type AnalysisSummary = {
  analysisId: string;
  prospectId: string;
  status: "running" | "failed" | "insufficient_evidence" | "scored";
  score: number | null;
  scoreReasons: AnalysisScoreReason[];
  findings: Finding[];
  draftId: string | null;
  provenance: "synthetic";
  scoreVersion: string;
  errorCode: string | null;
};

export const REVIEW_DECISIONS = ["approved", "rejected"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

/** Revisión de borrador: SOLO el owner de la organización puede decidir. */
export interface ReviewDraftInput {
  draftId: string;
  decision: ReviewDecision;
}

export interface ReviewDraftOutput {
  draftId: string;
  status: ReviewDecision;
  provenance: "synthetic";
}

// ---------------------------------------------------------------------------
// Errores de acciones (serializables y genéricos)
// ---------------------------------------------------------------------------

/**
 * Códigos públicos de fallo, alineados con los que traduce el frontend
 * (`src/lib/ui/action-errors.ts`). El servidor NO envía mensajes: el cliente
 * mapea cada código a copys fijos en español, así ningún texto interno del
 * proveedor de datos puede llegar a la pantalla.
 *
 * `UNAUTHORIZED` = sesión ausente/caducada: el frontend debe redirigir a
 * `/acceso` (hoy su tabla lo degrada con seguridad al caso genérico).
 */
export type PublicErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "VALIDATION"
  | "UNAVAILABLE"
  | "UNKNOWN";

export interface ActionFailure {
  ok: false;
  /** Código de la allowlist; sin mensaje, sin stack, sin detalles. */
  code: PublicErrorCode;
}

export type ActionResult<T> = { ok: true; data: T } | ActionFailure;
