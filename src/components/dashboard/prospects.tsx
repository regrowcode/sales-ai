/**
 * Lista de prospectos (mockup 02·a escritorio / 02·b móvil): empresa,
 * puntuación con segmentos, estado, señales, borrador y última evidencia —
 * todo con los datos REALES del contrato (`ProspectListItem`: signals,
 * draftStatus, latestEvidenceAt; una sola query por página).
 * Server Components; la celda de acciones es SIEMPRE la misma isla de
 * cliente (`AnalyzeButton`), que decide entre botón, enlace al detalle o
 * resultado en línea — así `router.refresh()` nunca desmonta el elemento
 * con el foco (criterio QA de foco estable).
 */

import Link from "next/link";
import { ChevronRightIcon } from "@/components/icons";
import { AnalyzeButton } from "@/components/dashboard/analyze-button";
import { CompanyMark } from "@/components/ui/widgets";
import { DraftStatusPill, ProspectStatusPill } from "@/components/ui/status-pill";
import { ScoreBar, SignalDots } from "@/components/ui/score";
import { formatStamp } from "@/lib/ui/format";
import { scoreTier } from "@/lib/ui/status";
import { prospectHref } from "@/lib/ui/hrefs";
import type { ProspectListItem } from "@/lib/dashboard/types";

const CARD_FOCUS =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400";

function scoreNumberClass(score: number | null): string {
  const tier = scoreTier(score);
  if (tier === "accent") return "text-accent-300";
  if (tier === "warn") return "text-warn-300";
  return "text-content-muted";
}

function markTone(row: ProspectListItem): "accent" | "info" | "muted" | "default" {
  if (row.status === "new") return "info";
  if (row.status === "dismissed") return "muted";
  if (row.score !== null && row.score >= 70) return "accent";
  return "default";
}

function canAnalyze(row: ProspectListItem): boolean {
  return row.score === null && row.status === "new";
}

function cardContent(row: ProspectListItem, now: string) {
  const analyzing = canAnalyze(row);
  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <CompanyMark name={row.name} tone={markTone(row)} />
          <div className="min-w-0">
            <p
              className={`truncate font-medium ${
                row.status === "dismissed" ? "text-content-muted" : "text-content-primary"
              }`}
            >
              {row.name}
            </p>
            <p className="mt-0.5 truncate font-mono text-[11px] text-content-muted">{row.normalizedDomain}</p>
          </div>
        </div>
        {analyzing ? (
          <span
            className="shrink-0 rounded-lg border border-line-strong bg-elevated px-2 py-1 text-[10px] font-medium text-accent-300"
            aria-hidden="true"
          >
            Analizar
          </span>
        ) : (
          <ChevronRightIcon className="mt-1 h-4 w-4 shrink-0 text-content-muted" />
        )}
      </div>
      <div className="mt-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className={`font-mono text-[14px] font-semibold tabular-nums ${scoreNumberClass(row.score)}`}>
            {row.score ?? "—"}
          </span>
          <ScoreBar signals={row.signals} compact />
        </div>
        <ProspectStatusPill status={row.status} />
      </div>
      <div className="mt-3 flex items-center justify-between border-t border-line-subtle pt-3">
        {row.draftStatus !== null ? (
          <DraftStatusPill status={row.draftStatus} compact />
        ) : analyzing ? (
          <span className="text-[11px] text-content-muted">Sin analizar aún</span>
        ) : (
          <span className="text-[11px] text-content-muted">Sin borrador</span>
        )}
        <span className="text-[11px] text-content-muted">
          {row.latestEvidenceAt === null ? "sin evidencia" : formatStamp(row.latestEvidenceAt, now)}
        </span>
      </div>
    </>
  );
}

export function ProspectsTable({
  rows,
  now = new Date().toISOString(),
}: {
  rows: readonly ProspectListItem[];
  now?: string;
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-surface">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-line bg-elevated/60">
            <th scope="col" className="px-5 py-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-content-muted">
              Empresa
            </th>
            <th scope="col" className="px-5 py-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-content-muted">
              Puntuación
            </th>
            <th scope="col" className="px-5 py-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-content-muted">
              Estado
            </th>
            <th scope="col" className="px-5 py-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-content-muted">
              Señales
            </th>
            <th scope="col" className="px-5 py-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-content-muted">
              Borrador
            </th>
            <th
              scope="col"
              title="Fecha de observación de la evidencia más reciente"
              className="px-5 py-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-content-muted"
            >
              Última evidencia
            </th>
            <th scope="col" className="w-40 px-5 py-3">
              <span className="sr-only">Acciones</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="border-b border-line-subtle transition-colors last:border-b-0 hover:bg-hover/50">
              <td className="px-5 py-4">
                <div className="flex items-center gap-3">
                  <CompanyMark name={row.name} tone={markTone(row)} />
                  <div className="min-w-0">
                    <p
                      className={`truncate font-medium ${
                        row.status === "dismissed" ? "text-content-muted" : "text-content-primary"
                      }`}
                    >
                      {row.name}
                    </p>
                    <p className="mt-0.5 truncate font-mono text-[12px] text-content-muted">{row.normalizedDomain}</p>
                  </div>
                </div>
              </td>
              <td className="px-5 py-4">
                {row.score === null ? (
                  <span className="font-mono text-[15px] font-semibold tabular-nums text-content-muted">—</span>
                ) : (
                  <div className="flex items-center gap-2.5">
                    <span className={`font-mono text-[15px] font-semibold tabular-nums ${scoreNumberClass(row.score)}`}>
                      {row.score}
                    </span>
                    <ScoreBar signals={row.signals} />
                  </div>
                )}
              </td>
              <td className="px-5 py-4">
                <ProspectStatusPill status={row.status} />
              </td>
              <td className="px-5 py-4">
                <SignalDots signals={row.signals} />
              </td>
              <td className="px-5 py-4">
                {row.draftStatus === null ? (
                  <span className="text-[13px] text-content-muted">—</span>
                ) : (
                  <DraftStatusPill status={row.draftStatus} compact />
                )}
              </td>
              <td className="px-5 py-4 text-[13px] text-content-secondary">
                {row.latestEvidenceAt === null ? "—" : formatStamp(row.latestEvidenceAt, now)}
              </td>
              <td className="px-5 py-4 text-right">
                <AnalyzeButton
                  prospectId={row.id}
                  prospectName={row.name}
                  analyzable={canAnalyze(row)}
                  compact
                  context="cell"
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ProspectCardList({
  rows,
  now = new Date().toISOString(),
}: {
  rows: readonly ProspectListItem[];
  now?: string;
}) {
  return (
    <div className="space-y-3">
      {rows.map((row) => {
        const analyzing = canAnalyze(row);
        return (
          <div
            key={row.id}
            className="group relative rounded-xl border border-line bg-surface p-4 transition-colors hover:border-accent-400/30"
          >
            {analyzing ? null : (
              <Link
                href={prospectHref(row.id)}
                className={`absolute inset-0 rounded-xl ${CARD_FOCUS}`}
                aria-label={`Ver detalle de ${row.name}`}
              />
            )}
            {/* Contenido visual sobre el enlace; solo la isla captura puntero. */}
            <div className="relative z-10 pointer-events-none">{cardContent(row, now)}</div>
            {/* Isla siempre montada: botón, resultado o nada — nunca se
                desmonta al refrescar, para no robar el foco. */}
            <AnalyzeButton
              prospectId={row.id}
              prospectName={row.name}
              analyzable={analyzing}
              compact
              context="card"
            />
          </div>
        );
      })}
    </div>
  );
}
