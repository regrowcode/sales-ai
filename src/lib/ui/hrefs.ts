/**
 * URL del dashboard (REG-51): pestaña, paginación, filtro de estado y
 * búsqueda viajan en searchParams para que el filtrado sea 100 % servidor.
 * Funciones puras y validadas (sin confianza en el cliente).
 */

export type DashboardTab = "prospectos" | "ejecuciones";

export const PROSPECT_FILTERS = [
  "todos",
  "new",
  "scored",
  "pending_review",
  "dismissed",
] as const;
export type ProspectFilter = (typeof PROSPECT_FILTERS)[number];

export const PROSPECT_FILTER_LABELS: Record<ProspectFilter, string> = {
  todos: "Todos",
  new: "Nuevos",
  scored: "Puntuados",
  pending_review: "Por revisar",
  dismissed: "Descartados",
};

/** Filtro de ejecuciones (mockup 03): Todas / Completadas / Con errores. */
export const RUN_FILTERS = ["todas", "completadas", "errores"] as const;
export type RunFilter = (typeof RUN_FILTERS)[number];

export const RUN_FILTER_LABELS: Record<RunFilter, string> = {
  todas: "Todas",
  completadas: "Completadas",
  errores: "Con errores",
};

/**
 * Etiqueta del KPI de total de ejecuciones (criterio QA): «Ejecuciones
 * totales» SOLO sin filtro — el total de la lista es el filtrado, así que
 * con filtro activo la etiqueta lo declara de forma inequívoca.
 */
export function runsTotalKpiLabel(runFilter: RunFilter): string {
  if (runFilter === "todas") return "Ejecuciones totales";
  return `Ejecuciones ${RUN_FILTER_LABELS[runFilter].toLowerCase()}`;
}

const MAX_SEARCH = 200;

export interface DashboardParams {
  tab: DashboardTab;
  /** Página 1-indexed. */
  page: number;
  estado: ProspectFilter;
  /** Filtro de la pestaña Ejecuciones (param `filtro`). */
  runFilter: RunFilter;
  q: string;
}

/** Normaliza searchParams crudos del framework (valores pueden ser array). */
export function parseDashboardParams(
  searchParams: Record<string, string | string[] | undefined>,
): DashboardParams {
  const pick = (key: string): string => {
    const value = searchParams[key];
    const raw = Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
    return raw.trim();
  };
  const tab = pick("tab") === "ejecuciones" ? "ejecuciones" : "prospectos";
  const parsedPage = Number.parseInt(pick("page"), 10);
  const page = Number.isInteger(parsedPage) && parsedPage >= 1 ? parsedPage : 1;
  const estadoRaw = pick("estado");
  const estado = (PROSPECT_FILTERS as readonly string[]).includes(estadoRaw)
    ? (estadoRaw as ProspectFilter)
    : "todos";
  const runFilterRaw = pick("filtro");
  const runFilter = (RUN_FILTERS as readonly string[]).includes(runFilterRaw)
    ? (runFilterRaw as RunFilter)
    : "todas";
  return { tab, page, estado, runFilter, q: pick("q").slice(0, MAX_SEARCH) };
}

/** Serializa solo los parámetros con valor; page 1 se omite para URLs limpias. */
export function dashboardHref(
  overrides: Partial<DashboardParams> & { tab: DashboardTab },
): string {
  const params = new URLSearchParams();
  const estado = overrides.estado ?? "todos";
  if (estado !== "todos") params.set("estado", estado);
  const runFilter = overrides.runFilter ?? "todas";
  if (runFilter !== "todas") params.set("filtro", runFilter);
  const q = overrides.q ?? "";
  if (q.length > 0) params.set("q", q);
  const page = overrides.page ?? 1;
  if (page > 1) params.set("page", String(page));
  if (overrides.tab === "ejecuciones") params.set("tab", "ejecuciones");
  const query = params.toString();
  return query.length > 0 ? `/dashboard?${query}` : "/dashboard";
}

/** Enlace de detalle de prospecto. */
export function prospectHref(id: string): string {
  return `/dashboard/prospectos/${encodeURIComponent(id)}`;
}

/** Restringe una búsqueda de texto a un prefijo seguro para query strings. */
export function normalizeSearch(value: string): string {
  return value.trim().slice(0, MAX_SEARCH);
}
