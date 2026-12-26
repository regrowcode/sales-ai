/**
 * Búsqueda y filtros del dashboard (mockup 02·a/02·b): form GET para que el
 * filtrado sea servidor y funcione sin JS; los chips son enlaces con estado.
 * Server Components.
 */

import Link from "next/link";
import { SearchIcon } from "@/components/icons";
import {
  PROSPECT_FILTERS,
  PROSPECT_FILTER_LABELS,
  dashboardHref,
  type DashboardParams,
} from "@/lib/ui/hrefs";

export function DashboardSearchForm({ params, id = "dashboard-q" }: { params: DashboardParams; id?: string }) {
  return (
    <form
      action="/dashboard"
      method="get"
      role="search"
      className="relative w-full md:w-64"
      aria-label="Buscar empresa o dominio"
    >
      <input type="hidden" name="tab" value={params.tab} />
      {params.estado !== "todos" ? <input type="hidden" name="estado" value={params.estado} /> : null}
      <label htmlFor={id} className="sr-only">
        Buscar empresa o dominio
      </label>
      <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-content-muted" />
      <input
        id={id}
        type="search"
        name="q"
        defaultValue={params.q}
        maxLength={200}
        placeholder="Buscar empresa o dominio…"
        className="h-11 w-full rounded-lg border border-line bg-elevated pl-10 pr-3.5 text-sm text-content-primary outline-none transition placeholder:text-content-muted focus:border-accent-400 focus:ring-2 focus:ring-accent-400/25 md:h-10"
      />
    </form>
  );
}

export function ProspectFilterChips({ params }: { params: DashboardParams }) {
  return (
    <div
      className="flex flex-wrap items-center gap-2"
      role="group"
      aria-label="Filtrar prospectos por estado"
    >
      {PROSPECT_FILTERS.map((filter) => {
        const active = params.estado === filter;
        const label = PROSPECT_FILTER_LABELS[filter];
        return active ? (
          <span
            key={filter}
            aria-current="true"
            className="inline-flex h-11 items-center rounded-lg border border-accent-400/25 bg-accent-glow px-3 text-[12px] font-medium text-accent-300 md:h-8"
          >
            {label}
          </span>
        ) : (
          <Link
            key={filter}
            href={dashboardHref({
              tab: "prospectos",
              estado: filter,
              q: params.q.length > 0 ? params.q : undefined,
            })}
            className="inline-flex h-11 items-center rounded-lg border border-line bg-elevated px-3 text-[12px] font-medium text-content-secondary transition-colors hover:border-line-strong hover:text-content-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400 md:h-8"
          >
            {label}
          </Link>
        );
      })}
    </div>
  );
}
