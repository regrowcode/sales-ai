/**
 * loading del detalle (mockup 06·h): skeletons con la estructura final
 * (cabecera, desglose, hallazgos, ficha y evidencias) sin saltos de layout.
 * Accesibilidad (criterio QA): UN solo anuncio de carga (role="status") y
 * todos los skeletons decorativos (aria-hidden).
 */

import { Skeleton } from "@/components/ui/skeletons";

export default function ProspectDetailLoading() {
  return (
    <div className="flex min-h-dvh bg-base">
      {/* Único anuncio accesible de carga. */}
      <p role="status" aria-live="polite" className="sr-only">
        Cargando el detalle del prospecto…
      </p>

      <div aria-hidden="true" className="flex min-h-dvh w-full bg-base">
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
      </aside>

      <div className="min-w-0 flex-1">
        <div className="flex h-14 items-center justify-between border-b border-line-subtle bg-surface px-4 md:hidden">
          <div className="flex items-center gap-2.5">
            <div className="skeleton h-9 w-9 rounded-lg" />
            <div className="skeleton h-3 w-28" />
          </div>
        </div>

        <div className="px-4 pt-4 md:px-8 md:pt-6">
          <Skeleton className="h-3 w-44" />

          <div className="mt-4 flex flex-col gap-4 rounded-2xl border border-line bg-surface p-4 md:flex-row md:items-center md:justify-between md:rounded-none md:border-0 md:border-b md:border-line-subtle md:bg-transparent md:p-0">
            <div className="flex items-start gap-3.5 md:gap-4">
              <Skeleton className="h-12 w-12 rounded-xl md:h-14 md:w-14 md:rounded-2xl" />
              <div className="space-y-2.5">
                <Skeleton className="h-5 w-48 max-w-full md:h-6 md:w-64" />
                <Skeleton className="h-3 w-64 max-w-full md:w-80" />
              </div>
            </div>
            <div className="flex items-center gap-4 border-t border-line-subtle pt-4 md:border-0 md:pt-0">
              <Skeleton className="h-16 w-16 rounded-full md:h-24 md:w-24" />
              <div className="space-y-2">
                <Skeleton className="h-3 w-28" />
                <Skeleton className="h-2.5 w-32" />
                <Skeleton className="h-5 w-24 rounded-full" />
              </div>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 md:mt-6 md:grid-cols-3 md:gap-6">
            <div className="space-y-4 md:col-span-2 md:space-y-6">
              <div className="rounded-2xl border border-line bg-surface p-4 md:p-6">
                <div className="flex items-center justify-between">
                  <Skeleton className="h-3.5 w-48" />
                  <Skeleton className="h-4 w-24" />
                </div>
                <div className="mt-4 space-y-2 md:mt-5 md:space-y-3">
                  <Skeleton className="h-14 w-full rounded-xl md:h-16" />
                  <Skeleton className="h-14 w-full rounded-xl md:h-16" />
                  <Skeleton className="h-14 w-full rounded-xl md:h-16" />
                  <Skeleton className="h-14 w-full rounded-xl md:h-16" />
                </div>
              </div>
              <div className="rounded-2xl border border-line bg-surface p-4 md:p-6">
                <div className="flex items-center justify-between">
                  <Skeleton className="h-3.5 w-24" />
                  <Skeleton className="h-3 w-32" />
                </div>
                <div className="mt-4 space-y-4 md:mt-5">
                  <Skeleton className="h-20 w-full rounded-lg" />
                  <Skeleton className="h-20 w-full rounded-lg" />
                </div>
              </div>
            </div>
            <div className="space-y-4 md:space-y-6">
              <div className="rounded-2xl border border-line bg-surface p-4 md:p-6">
                <Skeleton className="h-3.5 w-16" />
                <div className="mt-4 space-y-3">
                  <Skeleton className="h-3 w-full" />
                  <Skeleton className="h-3 w-4/5" />
                  <Skeleton className="h-3 w-full" />
                  <Skeleton className="h-3 w-3/5" />
                  <Skeleton className="h-3 w-4/5" />
                </div>
              </div>
              <div className="rounded-2xl border border-line bg-surface p-4 md:p-6">
                <div className="flex items-center justify-between">
                  <Skeleton className="h-3.5 w-20" />
                  <Skeleton className="h-3 w-16" />
                </div>
                <div className="mt-4 space-y-2.5">
                  <Skeleton className="h-12 w-full rounded-xl" />
                  <Skeleton className="h-12 w-full rounded-xl" />
                  <Skeleton className="h-12 w-full rounded-xl" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      </div>
    </div>
  );
}
