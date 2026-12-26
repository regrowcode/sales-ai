/**
 * Tarjeta KPI, avatar, paginación, control segmentado y switch apagado
 * (design/tokens.md §4 y §6). Componentes de presentación puros.
 */

import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "@/components/icons";
import { initials } from "@/lib/ui/format";

export function KpiCard({
  eyebrow,
  value,
  delta,
  note,
  children,
}: {
  eyebrow: string;
  value: ReactNode;
  delta?: ReactNode;
  note?: string;
  children?: ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-line bg-surface p-5">
      <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-content-muted">{eyebrow}</p>
      <div className="mt-2.5 flex items-baseline gap-2">
        <p className="text-[26px] font-semibold leading-none tabular-nums text-content-primary">{value}</p>
        {delta}
      </div>
      {note ? <p className="mt-2 text-[12px] text-content-muted">{note}</p> : null}
      {children}
    </div>
  );
}

/** Barra de consumo sobre el presupuesto diario del coste. */
export function BudgetBar({ used, limit }: { used: number; limit: number }) {
  const ratio = limit > 0 ? Math.min(100, Math.max(0, (used / limit) * 100)) : 0;
  return (
    <div className="mt-2 flex items-center gap-2">
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-inset">
        <div className="h-full rounded-full bg-accent-400" style={{ width: `${ratio}%` }} />
      </div>
      <p className="whitespace-nowrap text-[12px] tabular-nums text-content-muted">de {limit}</p>
    </div>
  );
}

export function Avatar({ name, size = "md" }: { name: string; size?: "sm" | "md" }) {
  const dims = size === "md" ? "h-9 w-9 text-[12px]" : "h-9 w-9 text-[11px]";
  return (
    <div
      className={`flex ${dims} items-center justify-center rounded-full border border-accent-400/30 bg-accent-500/10 font-semibold text-accent-300`}
      aria-hidden="true"
    >
      {initials(name)}
    </div>
  );
}

/** Iniciales de empresa en tarjetas y filas (estado según tokens §2.3). */
export function CompanyMark({
  name,
  tone = "default",
}: {
  name: string;
  tone?: "default" | "accent" | "info" | "muted";
}) {
  const tones = {
    accent: "border-accent-400/20 bg-accent-glow text-accent-300",
    info: "border-info-400/25 bg-info-400/10 text-info-300",
    default: "border-line bg-elevated text-content-secondary",
    muted: "border-line bg-elevated text-content-muted",
  } as const;
  return (
    <div
      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border text-[12px] font-semibold ${tones[tone]}`}
      aria-hidden="true"
    >
      {initials(name)}
    </div>
  );
}

/** Paginación estable (contrato PageInfo del backend): "Mostrando 1–6 de 47" + ventana de páginas. */
export function Pagination({
  page,
  pageSize,
  total,
  hrefForPage,
}: {
  page: number;
  pageSize: number;
  total: number;
  hrefForPage: (page: number) => string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  /** Página solicitada fuera de rango: la navegación vuelve al rango válido. */
  const outOfRange = page > pages;
  const current = Math.min(page, pages);
  const from = total === 0 ? 0 : (current - 1) * pageSize + 1;
  const to = Math.min(current * pageSize, total);

  const numbers: number[] = [];
  for (let n = Math.max(1, current - 1); n <= Math.min(pages, current + 1); n += 1) numbers.push(n);
  if (!numbers.includes(1)) numbers.unshift(1);
  if (!numbers.includes(pages)) numbers.push(pages);

  const linkClasses =
    "inline-flex h-11 w-11 items-center justify-center rounded-lg border border-line text-[12px] font-medium tabular-nums text-content-secondary transition-colors hover:border-line-strong hover:text-content-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400 md:h-8 md:w-8";

  return (
    <nav
      className="flex flex-wrap items-center justify-between gap-3 border-t border-line-subtle bg-elevated/40 px-5 py-3.5"
      aria-label="Paginación"
    >
      <p className="text-[12px] tabular-nums text-content-muted">
        {outOfRange ? (
          <>
            Página {page} fuera de rango ·{" "}
            <Link
              href={hrefForPage(1)}
              className="text-accent-300 underline underline-offset-2 transition-colors hover:text-accent-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400"
            >
              volver a la primera
            </Link>
          </>
        ) : (
          <>
            Mostrando {from}–{to} de {total}
          </>
        )}
      </p>
      <div className="flex items-center gap-1">
        {current > 1 ? (
          <Link href={hrefForPage(current - 1)} className={linkClasses} aria-label="Página anterior" rel="prev">
            <ChevronLeftIcon className="h-4 w-4" />
          </Link>
        ) : (
          <span
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-line-subtle text-content-muted/50 md:h-8 md:w-8"
            aria-hidden="true"
          >
            <ChevronLeftIcon className="h-4 w-4" />
          </span>
        )}
        {numbers.map((n, index) => {
          const previous = numbers[index - 1];
          const gap = previous !== undefined && n - previous > 1;
          return (
            <span key={n} className="flex items-center gap-1">
              {gap ? <span className="px-1 text-[12px] text-content-muted">…</span> : null}
              {n === current && !outOfRange ? (
                <span
                  className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-accent-400/25 bg-accent-glow text-[12px] font-semibold tabular-nums text-accent-300 md:h-8 md:w-8"
                  aria-current="page"
                >
                  {n}
                </span>
              ) : (
                <Link href={hrefForPage(n)} className={linkClasses} aria-label={`Página ${n}`}>
                  {n}
                </Link>
              )}
            </span>
          );
        })}
        {current < pages ? (
          <Link href={hrefForPage(current + 1)} className={linkClasses} aria-label="Página siguiente" rel="next">
            <ChevronRightIcon className="h-4 w-4" />
          </Link>
        ) : (
          <span
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-line-subtle text-content-muted/50 md:h-8 md:w-8"
            aria-hidden="true"
          >
            <ChevronRightIcon className="h-4 w-4" />
          </span>
        )}
      </div>
    </nav>
  );
}

/** Control segmentado móvil: Prospectos · Ejecuciones (área ≥ 44 px en móvil). */
export function SegmentedTabs({
  items,
}: {
  items: { label: string; href: string; active: boolean }[];
}) {
  return (
    <nav className="flex rounded-xl border border-line bg-elevated p-1" aria-label="Vistas del panel">
      {items.map(({ label, href, active }) =>
        active ? (
          <span
            key={href}
            aria-current="page"
            className="flex min-h-11 flex-1 items-center justify-center rounded-lg bg-accent-glow px-3 py-2 text-center text-[13px] font-semibold text-accent-300 ring-1 ring-inset ring-accent-400/20 md:min-h-0"
          >
            {label}
          </span>
        ) : (
          <Link
            key={href}
            href={href}
            className="flex min-h-11 flex-1 items-center justify-center rounded-lg px-3 py-2 text-center text-[13px] font-medium text-content-secondary transition-colors hover:text-content-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400 md:min-h-0"
          >
            {label}
          </Link>
        ),
      )}
    </nav>
  );
}

/** Switch decorativo de programación diaria: apagado por defecto (scheduler off). */
export function SchedulerSwitch() {
  return (
    <span className="relative inline-flex h-5 w-9 items-center rounded-full border border-line-strong bg-inset" aria-hidden="true">
      <span className="ml-0.5 h-4 w-4 rounded-full bg-[#4A5652]" />
    </span>
  );
}
