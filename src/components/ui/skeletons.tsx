/**
 * Estados de carga (design/tokens.md §6): skeletons con shimmer que replican
 * la estructura final para evitar saltos de layout.
 */

import type { ReactNode } from "react";

export function Skeleton({
  className = "",
  children,
}: {
  className?: string;
  children?: ReactNode;
}) {
  return <div className={`skeleton ${className}`}>{children}</div>;
}

/** Fila de tabla de prospectos en carga (06·a). */
export function ProspectRowSkeleton() {
  return (
    <div className="flex items-center gap-6 px-5 py-4">
      <Skeleton className="h-9 w-9 rounded-lg" />
      <div className="flex-1 space-y-1.5">
        <Skeleton className="h-3 w-40" />
        <Skeleton className="h-2.5 w-32" />
      </div>
      <Skeleton className="h-6 w-12" />
      <Skeleton className="h-6 w-20 rounded-full" />
      <Skeleton className="h-6 w-16" />
      <Skeleton className="h-3 w-20" />
    </div>
  );
}

/** Tarjeta de prospecto móvil en carga (06·d): misma estructura que la real. */
export function ProspectCardSkeleton() {
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <div className="flex items-center gap-3">
        <Skeleton className="h-10 w-10 rounded-lg" />
        <div className="flex-1 space-y-1.5">
          <Skeleton className="h-3 w-32" />
          <Skeleton className="h-2.5 w-24" />
        </div>
      </div>
      <div className="mt-3 flex items-center justify-between">
        <Skeleton className="h-4 w-16" />
        <Skeleton className="h-5 w-20 rounded-full" />
      </div>
      <Skeleton className="mt-3 h-2.5 w-full" />
    </div>
  );
}

/** KPI compacto móvil en carga (06·d). */
export function MobileKpiSkeleton() {
  return (
    <div className="rounded-xl border border-line bg-surface p-3.5">
      <Skeleton className="h-2.5 w-20" />
      <Skeleton className="mt-2 h-6 w-10" />
    </div>
  );
}

/** Control segmentado móvil en carga (06·d). */
export function SegmentedTabsSkeleton() {
  return (
    <div className="flex rounded-xl border border-line bg-elevated p-1">
      <Skeleton className="h-11 flex-1 rounded-lg" />
      <Skeleton className="h-11 flex-1 rounded-lg" />
    </div>
  );
}

/** Cabecera de tabla en carga (06·a). */
export function TableHeadSkeleton({ columns = 6 }: { columns?: number }) {
  return (
    <div className="flex gap-8 border-b border-line bg-elevated/60 px-5 py-3.5">
      {Array.from({ length: columns }, (_, index) => (
        <Skeleton key={index} className="h-2.5 w-20" />
      ))}
    </div>
  );
}

/** Tarjeta KPI en carga (06·a / 06·d). */
export function KpiSkeleton() {
  return (
    <div className="rounded-2xl border border-line bg-surface p-5">
      <Skeleton className="h-2.5 w-24" />
      <Skeleton className="mt-3 h-7 w-16" />
      <Skeleton className="mt-3 h-2.5 w-28" />
    </div>
  );
}

/** Fila de ejecución en carga (mismo patrón que 06·a). */
export function RunRowSkeleton() {
  return (
    <div className="flex items-center gap-6 px-5 py-4">
      <div className="flex-1 space-y-1.5">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-2.5 w-40" />
      </div>
      <Skeleton className="h-6 w-20 rounded-full" />
      <Skeleton className="h-3 w-16" />
      <Skeleton className="h-3 w-24" />
    </div>
  );
}

/** Paginación estable durante la carga (06·a). */
export function PaginationSkeleton() {
  return (
    <div className="flex items-center justify-between border-t border-line-subtle bg-elevated/40 px-5 py-3.5">
      <Skeleton className="h-2.5 w-40" />
      <div className="flex items-center gap-1">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-8 w-8 rounded-lg" />
        ))}
      </div>
    </div>
  );
}
