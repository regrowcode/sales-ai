/**
 * REG-51 · Lecturas del dashboard para Server Components.
 *
 * Este módulo es el punto de integración del FRONTEND con el backend: cada
 * página privada resuelve el viewer UNA vez (`requireViewer`, redirige a
 * `/acceso` sin sesión válida) y pasa ese viewer a los loaders. Así cada
 * render hace un número acotado y predecible de consultas, sin resoluciones
 * de sesión repetidas y SIN caché compartida entre peticiones.
 *
 * Ejemplo (`/dashboard`):
 * ```ts
 * const viewer = await requireViewer();
 * const [prospects, runs, summary, campaigns] = await Promise.all([
 *   getProspectList(viewer, searchParams),
 *   getRunList(viewer, searchParams),
 *   getDashboardSummary(viewer),
 *   getCampaigns(viewer),
 * ]);
 * ```
 *
 * El uso de `cookies()` en la resolución del viewer ya marca las rutas como
 * dinámicas: NO añadir `unstable_cache` ni `fetch` con caché sobre estos
 * datos (sería caché compartida entre usuarios).
 */

import { UUID } from "@/lib/analysis/rules";
import { NotFoundError } from "@/lib/data/errors";
import type { RunStatusFilter } from "./types";
import type { Viewer } from "./session";
import {
  dashboardSummary as dashboardSummaryQuery,
  getProspectDetail as getProspectDetailQuery,
  listCampaigns as listCampaignsQuery,
  listProspectsPage as listProspectsPageQuery,
  listRunsPage as listRunsPageQuery,
  type ProspectListArgs,
} from "./queries";
import type {
  CampaignSummary,
  DashboardSummary,
  ProspectDetailResult,
  ProspectListResult,
  RunListResult,
} from "./types";

export { getViewer, requireViewer, dataConfig } from "./session";
export type { Viewer } from "./session";

/** UUID válido o NotFound genérico (parámetros de URL nunca llegan a la base). */
function requireUuid(value: string): string {
  if (typeof value !== "string" || !UUID.test(value)) {
    throw new NotFoundError();
  }
  return value.toLowerCase();
}

/** Lista paginada de prospectos (filtros de estado y búsqueda saneada). */
export async function getProspectList(
  viewer: Viewer,
  query: ProspectListArgs = {},
): Promise<ProspectListResult> {
  return listProspectsPageQuery(viewer.db, viewer.organizationId, query);
}

/** KPIs del dashboard (totales reales, sin cálculos en el cliente). */
export async function getDashboardSummary(viewer: Viewer): Promise<DashboardSummary> {
  return dashboardSummaryQuery(viewer.db, viewer.organizationId);
}

/** Lista paginada de ejecuciones con el nombre de campaña resuelto y filtro
 * de estado (Todas / Completadas / Con errores). */
export async function getRunList(
  viewer: Viewer,
  query: {
    page?: number | string;
    pageSize?: number | string;
    status?: RunStatusFilter | string;
  } = {},
): Promise<RunListResult> {
  return listRunsPageQuery(viewer.db, viewer.organizationId, query);
}

/** Campañas de la organización (barra lateral y selector de búsqueda). */
export async function getCampaigns(viewer: Viewer): Promise<CampaignSummary[]> {
  return listCampaignsQuery(viewer.db, viewer.organizationId);
}

/**
 * Detalle de prospecto por id de ruta. Un id malformado o ajeno produce el
 * MISMO error genérico (IDOR-safe): la RLS oculta filas ajenas y aquí los
 * ids inválidos nunca llegan a la base.
 */
export async function getProspectDetail(
  viewer: Viewer,
  prospectId: string,
): Promise<ProspectDetailResult> {
  const id = requireUuid(prospectId);
  return getProspectDetailQuery(viewer.db, viewer.organizationId, id);
};
