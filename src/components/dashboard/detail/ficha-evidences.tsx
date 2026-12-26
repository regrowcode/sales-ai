/**
 * Ficha del prospecto y evidencias (mockup 04·a/04·d): metadatos y fuentes
 * guardadas con URL, fecha y tipo de señal. Server Component. Los tipos son
 * estructurales: aceptan `EvidenceItem` del contrato del backend.
 */

import type { ProspectStatus } from "@/lib/domain/types";
import { ExternalIcon } from "@/components/icons";
import { formatDateEs, formatStamp } from "@/lib/ui/format";
import { PROSPECT_STATUS_LABELS, SIGNAL_KIND_LABELS } from "@/lib/ui/status";
import { isSafeExternalUrl, urlLabel } from "@/lib/ui/url";

/** Mínimo estructural que el panel necesita (lo satisface EvidenceItem). */
export interface EvidenceLike {
  id: string;
  sourceUrl: string;
  observedAt: string;
  signalKind: "intent" | "fact";
}

export function FichaPanel({
  prospect,
  campaignName,
  lastEvidenceAt,
  now = new Date().toISOString(),
}: {
  prospect: {
    id: string;
    normalizedDomain: string;
    website: string | null;
    status: ProspectStatus;
    createdAt: string;
  };
  campaignName: string | null;
  lastEvidenceAt: string | null;
  now?: string;
}) {
  return (
    <section className="rounded-2xl border border-line bg-surface p-4 md:p-6" aria-label="Ficha del prospecto">
      <h2 className="mb-3 text-[14px] font-semibold text-content-primary md:mb-4 md:text-[15px]">Ficha</h2>
      <dl className="space-y-2.5 text-[12.5px] md:space-y-3 md:text-[13px]">
        <div className="flex items-center justify-between gap-4">
          <dt className="shrink-0 text-content-muted">Dominio canónico</dt>
          <dd className="truncate font-mono text-[11px] text-content-secondary md:text-[12px]">
            {prospect.normalizedDomain}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="shrink-0 text-content-muted">Sitio web</dt>
          <dd className="min-w-0 truncate font-mono text-[11px] md:text-[12px]">
            {prospect.website !== null && isSafeExternalUrl(prospect.website) ? (
              <a
                href={prospect.website}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-info-300 transition-colors hover:text-accent-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400"
              >
                {urlLabel(prospect.website)}
                <ExternalIcon className="h-3 w-3" />
              </a>
            ) : (
              <span className="text-content-muted">—</span>
            )}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="shrink-0 text-content-muted">Estado</dt>
          <dd className="text-content-secondary">{PROSPECT_STATUS_LABELS[prospect.status]}</dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="shrink-0 text-content-muted">Campaña</dt>
          <dd className="truncate text-right text-content-secondary">{campaignName ?? "—"}</dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="shrink-0 text-content-muted">Primera detección</dt>
          <dd className="text-content-secondary">{formatDateEs(prospect.createdAt)}</dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="shrink-0 text-content-muted">Última evidencia</dt>
          <dd className="text-content-secondary">
            {lastEvidenceAt === null ? "—" : formatStamp(lastEvidenceAt, now)}
          </dd>
        </div>
        <div className="border-t border-line-subtle pt-2.5 md:pt-3">
          <dt className="text-content-muted">ID de prospecto</dt>
          <dd className="mt-1 break-all font-mono text-[11px] text-content-muted">{prospect.id}</dd>
        </div>
      </dl>
    </section>
  );
}

export function EvidencesPanel({ evidences }: { evidences: readonly EvidenceLike[] }) {
  return (
    <section className="rounded-2xl border border-line bg-surface p-4 md:p-6" aria-label="Evidencias">
      <div className="mb-3 flex items-center justify-between md:mb-4">
        <h2 className="text-[14px] font-semibold text-content-primary md:text-[15px]">Evidencias</h2>
        <span className="text-[11px] text-content-muted md:text-[12px]">{evidences.length} fuentes</span>
      </div>
      {evidences.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line-strong bg-elevated/40 px-4 py-8 text-center">
          <p className="text-[12.5px] leading-relaxed text-content-muted">
            Sin fuentes todavía.
            <br />
            Se guardarán URL, fecha y cita de cada observación.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {evidences.map((evidence) => (
            <div
              key={evidence.id}
              className="flex items-center gap-3 rounded-xl border border-line-subtle bg-elevated/50 px-3.5 py-3"
            >
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${evidence.signalKind === "fact" ? "bg-accent-400" : "bg-warn-400"}`}
                title={SIGNAL_KIND_LABELS[evidence.signalKind]}
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate font-mono text-[12px] text-content-secondary">
                  {isSafeExternalUrl(evidence.sourceUrl) ? (
                    <a
                      href={evidence.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="transition-colors hover:text-accent-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400"
                    >
                      {urlLabel(evidence.sourceUrl)}
                    </a>
                  ) : (
                    urlLabel(evidence.sourceUrl)
                  )}
                </p>
                <p className="mt-0.5 text-[11px] text-content-muted">
                  {SIGNAL_KIND_LABELS[evidence.signalKind]} · {formatDateEs(evidence.observedAt)}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
