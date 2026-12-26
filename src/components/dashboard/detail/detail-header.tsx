/**
 * Cabecera del prospecto (mockup 04·a/04·b/04·c/04·d): migas, identidad,
 * anillo de puntuación con umbral y acción de análisis. Server Component con
 * una sola isla de cliente («Analizar» / «Volver a analizar»).
 */

import Link from "next/link";
import type { ProspectStatus } from "@/lib/domain/types";
import { ArrowLeftIcon, ChevronRightIcon, ExternalIcon } from "@/components/icons";
import { AnalyzeButton } from "@/components/dashboard/analyze-button";
import { CompanyMark } from "@/components/ui/widgets";
import { ProspectStatusPill, ThresholdPill } from "@/components/ui/status-pill";
import { ScoreRing } from "@/components/ui/score";
import { formatDateEs, formatStamp } from "@/lib/ui/format";
import { isSafeExternalUrl } from "@/lib/ui/url";

export function DetailBreadcrumb({ name }: { name: string }) {
  return (
    <nav className="flex items-center gap-2 text-[12px] text-content-muted" aria-label="Migas de pan">
      <Link
        href="/dashboard"
        className="inline-flex items-center gap-1.5 transition-colors hover:text-content-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400"
      >
        <ArrowLeftIcon className="h-3.5 w-3.5" />
        Prospectos
      </Link>
      <ChevronRightIcon className="h-3 w-3" />
      <span className="truncate text-content-secondary" aria-current="page">
        {name}
      </span>
    </nav>
  );
}

export function DetailHeader({
  prospect,
  campaignName,
  score,
  analyzed,
  now = new Date().toISOString(),
}: {
  prospect: {
    id: string;
    name: string;
    normalizedDomain: string;
    website: string | null;
    status: ProspectStatus;
    createdAt: string;
  };
  campaignName: string | null;
  score: number | null;
  analyzed: boolean;
  now?: string;
}) {
  const markTone =
    prospect.status === "new"
      ? "info"
      : prospect.status === "dismissed"
        ? "muted"
        : score !== null && score >= 70
          ? "accent"
          : "default";

  return (
    <header className="rounded-2xl border border-line bg-surface p-4 md:rounded-none md:border-0 md:border-b md:border-line-subtle md:bg-transparent md:p-0">
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between md:gap-6">
        <div className="flex items-start gap-3.5 md:gap-4">
          <CompanyMark name={prospect.name} tone={markTone} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 md:gap-2.5">
              <h1 className="text-[16px] font-semibold leading-tight tracking-tight text-content-primary md:text-[22px]">
                {prospect.name}
              </h1>
              <ProspectStatusPill status={prospect.status} />
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 md:mt-2 md:gap-x-3 md:gap-y-1.5 md:text-[13px]">
              <span className="inline-flex items-center gap-1.5 font-mono text-[12px] text-content-secondary">
                {isSafeExternalUrl(prospect.website ?? "")
                  ? (
                      <a
                        href={prospect.website ?? undefined}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 transition-colors hover:text-accent-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400"
                      >
                        {prospect.normalizedDomain}
                        <ExternalIcon className="h-3.5 w-3.5 text-content-muted" />
                      </a>
                    )
                  : prospect.normalizedDomain}
              </span>
              <span className="h-1 w-1 rounded-full bg-line-strong" aria-hidden="true" />
              <span className="text-[12px] text-content-muted md:text-[13px]">
                Campaña: {campaignName ?? "—"}
              </span>
              <span className="h-1 w-1 rounded-full bg-line-strong" aria-hidden="true" />
              <span className="text-[12px] text-content-muted md:text-[13px]">
                Detectado {formatStamp(prospect.createdAt, now)}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-4 border-t border-line-subtle pt-4 md:border-0 md:pt-0">
          <ScoreRing score={score} size="md" inner="bg-base" />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-semibold text-content-primary">
              {score === null ? "Puntuación pendiente" : "Puntuación global"}
            </p>
            <p className="mt-0.5 text-[11px] text-content-muted md:mt-1 md:text-[12px]">
              {score === null ? "Sin evidencia suficiente para puntuar" : "Umbral de borrador: 70/100"}
            </p>
            <div className="mt-1.5 md:mt-2">
              <ThresholdPill score={score} />
            </div>
          </div>
          <div className="hidden shrink-0 md:block">
            <AnalyzeButton
              prospectId={prospect.id}
              prospectName={prospect.name}
              analyzable
              analyzed={analyzed}
              variant={analyzed ? "secondary" : "primary"}
            />
          </div>
        </div>
      </div>

      <div className="mt-4 md:hidden">
        <AnalyzeButton
          prospectId={prospect.id}
          prospectName={prospect.name}
          analyzable
          analyzed={analyzed}
          variant={analyzed ? "secondary" : "primary"}
        />
      </div>

      <p className="mt-3 hidden text-[12px] text-content-muted md:block">
        Primera detección: {formatDateEs(prospect.createdAt)}
      </p>
    </header>
  );
}
