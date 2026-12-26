/**
 * loading de /dashboard (mockup 06·a escritorio / 06·d móvil).
 *
 * Accesibilidad (criterio QA): UN solo anuncio de carga (role="status" +
 * aria-live) para lectores de pantalla; todos los skeletons son
 * decorativos (aria-hidden) y replican la estructura final de CADA
 * breakpoint — móvil: segmentado → búsqueda → 2 KPIs → chips → tarjetas;
 * escritorio: cabecera → 4 KPIs → tabla — sin saltos de layout.
 */

import {
  KpiSkeleton,
  MobileKpiSkeleton,
  PaginationSkeleton,
  ProspectCardSkeleton,
  ProspectRowSkeleton,
  SegmentedTabsSkeleton,
  TableHeadSkeleton,
} from "@/components/ui/skeletons";

export default function DashboardLoading() {
  return (
    <div className="flex min-h-dvh bg-base">
      {/* Único anuncio accesible de carga. */}
      <p role="status" aria-live="polite" className="sr-only">
        Cargando el panel de prospectos y ejecuciones…
      </p>

      <div aria-hidden="true" className="flex min-h-dvh w-full bg-base">
        {/* Sidebar de escritorio */}
        <aside className="hidden w-64 shrink-0 flex-col border-r border-line-subtle bg-surface md:flex">
          <div className="flex h-16 items-center gap-3 border-b border-line-subtle px-5">
            <div className="skeleton h-9 w-9 rounded-xl" />
            <div className="flex-1 space-y-1.5">
              <div className="skeleton h-3 w-20" />
              <div className="skeleton h-2.5 w-12" />
            </div>
          </div>
          <nav className="flex-1 space-y-1 px-3 py-4">
            <div className="skeleton h-10 w-full rounded-lg" />
            <div className="skeleton h-10 w-full rounded-lg" />
            <div className="skeleton mt-6 h-32 w-full rounded-xl" />
          </nav>
          <div className="border-t border-line-subtle p-4">
            <div className="flex items-center gap-3">
              <div className="skeleton h-9 w-9 rounded-full" />
              <div className="flex-1 space-y-1.5">
                <div className="skeleton h-3 w-24" />
                <div className="skeleton h-2.5 w-16" />
              </div>
            </div>
          </div>
        </aside>

        <div className="min-w-0 flex-1">
          {/* Barra superior móvil (con logout y acción manual) */}
          <div className="flex h-14 items-center justify-between border-b border-line-subtle bg-surface px-4 md:hidden">
            <div className="flex items-center gap-2.5">
              <div className="skeleton h-8 w-8 rounded-lg" />
              <div className="skeleton h-3 w-24" />
            </div>
            <div className="flex items-center gap-2">
              <div className="skeleton h-11 w-11 rounded-lg" />
              <div className="skeleton h-11 w-11 rounded-lg" />
              <div className="skeleton h-9 w-9 rounded-full" />
            </div>
          </div>

          {/* Cabecera de escritorio (06·a) */}
          <div className="hidden items-center justify-between border-b border-line-subtle px-8 py-5 md:flex">
            <div>
              <div className="skeleton h-6 w-32" />
              <div className="skeleton mt-2 h-3 w-56" />
            </div>
            <div className="flex items-center gap-3">
              <div className="skeleton h-10 w-64 rounded-lg" />
              <button
                type="button"
                disabled
                className="inline-flex h-10 cursor-wait items-center gap-2 rounded-lg bg-accent-600 px-4 text-sm font-semibold text-accent-on/70 opacity-80"
              >
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-accent-on/30 border-t-accent-on/70" />
                Cargando…
              </button>
            </div>
          </div>

          {/* Móvil: segmentado → búsqueda (orden del mockup 02·b/06·d) */}
          <div className="space-y-3 px-4 pt-4 md:hidden">
            <SegmentedTabsSkeleton />
            <div className="skeleton h-11 w-full rounded-lg" />
          </div>

          {/* KPIs: 2 en móvil (06·d) · 4 en escritorio (06·a) */}
          <div className="grid grid-cols-2 gap-3 px-4 pt-4 md:grid-cols-4 md:gap-4 md:px-8 md:py-6">
            <div className="md:hidden">
              <MobileKpiSkeleton />
            </div>
            <div className="md:hidden">
              <MobileKpiSkeleton />
            </div>
            <div className="hidden md:block">
              <KpiSkeleton />
            </div>
            <div className="hidden md:block">
              <KpiSkeleton />
            </div>
            <div className="hidden md:block">
              <KpiSkeleton />
            </div>
            <div className="hidden md:block">
              <KpiSkeleton />
            </div>
          </div>

          {/* Chips de filtro */}
          <div className="mt-4 flex gap-2 px-4 pb-1 md:mt-0 md:px-8 md:py-4">
            <div className="skeleton h-11 w-16 rounded-lg md:h-8" />
            <div className="skeleton h-11 w-20 rounded-lg md:h-8" />
            <div className="skeleton h-11 w-24 rounded-lg md:h-8" />
            <div className="skeleton hidden h-8 w-16 rounded-lg md:block" />
            <div className="skeleton hidden h-8 w-24 rounded-lg md:block" />
          </div>

          {/* Contenido: tarjetas en móvil (06·d) · tabla en escritorio (06·a) */}
          <div className="px-4 pb-8 pt-3 md:px-8 md:pb-8">
            <div className="space-y-3 md:hidden">
              <ProspectCardSkeleton />
              <ProspectCardSkeleton />
              <ProspectCardSkeleton />
            </div>
            <div className="hidden overflow-hidden rounded-2xl border border-line bg-surface md:block">
              <TableHeadSkeleton />
              <div className="divide-y divide-line-subtle">
                <ProspectRowSkeleton />
                <ProspectRowSkeleton />
                <ProspectRowSkeleton />
                <ProspectRowSkeleton />
                <ProspectRowSkeleton />
                <ProspectRowSkeleton />
              </div>
              <PaginationSkeleton />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
