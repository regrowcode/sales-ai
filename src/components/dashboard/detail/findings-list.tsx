/**
 * Hallazgos con citas (mockup 04·a/04·c/04·d): hecho ≠ hipótesis. Los hechos
 * citan fuente (URL + fecha observada + cita literal) y puntúan; las hipótesis
 * se marcan y no puntúan. Tipos reales de reg50-v1. Server Component.
 */

import type { Finding } from "@/lib/analysis/rules";
import type { ReactNode } from "react";
import { ExternalIcon, SparkleIcon } from "@/components/icons";
import { FindingKindBadge } from "@/components/ui/status-pill";
import { formatConfidence, formatDateEs, formatTimeEs } from "@/lib/ui/format";
import { SIGNAL_LABELS } from "@/lib/ui/status";
import { isSafeExternalUrl, urlLabel } from "@/lib/ui/url";

function SourceLink({ url, fallback }: { url: string; fallback: string }) {
  if (!isSafeExternalUrl(url)) {
    return <span className="font-mono text-info-300">{fallback}</span>;
  }
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 font-mono text-info-300 transition-colors hover:text-accent-300 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400"
    >
      {urlLabel(url)}
      <ExternalIcon className="h-3 w-3" />
    </a>
  );
}

function Citation({
  quote,
  sourceUrl,
  observedAt,
  evidenceId,
  accent,
  note,
}: {
  quote: string;
  sourceUrl: string;
  observedAt: string;
  evidenceId: string;
  accent: boolean;
  note?: string;
}) {
  return (
    <div
      className={`mt-2.5 rounded-lg border-l-2 bg-inset px-3 py-2.5 md:px-4 md:py-3 ${
        accent ? "border-accent-400/50" : "border-warn-400/50"
      }`}
    >
      {note ? <p className="text-[12px] italic leading-relaxed text-content-muted">{note}</p> : null}
      <p className="break-words font-mono text-[11.5px] leading-relaxed text-content-secondary md:text-[12.5px]">
        {`“${quote}”`}
      </p>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] text-content-muted md:mt-2 md:gap-x-3 md:text-[11px]">
        <SourceLink url={sourceUrl} fallback={urlLabel(sourceUrl)} />
        <span>
          Observado: {formatDateEs(observedAt)} · {formatTimeEs(observedAt)}
        </span>
        <span className="rounded border border-line px-1.5 py-0.5 font-mono text-[10px]">{evidenceId.slice(0, 8)}</span>
      </div>
    </div>
  );
}

export function FindingsList({
  findings,
  evidences,
  emptyAction,
}: {
  findings: readonly Finding[];
  /** Solo se usa para resolver la confianza de cada hallazgo por id. */
  evidences: readonly { id: string; confidence: number | null }[];
  /** CTA dentro del estado vacío (mockup 04·d: «Analizar ahora»). */
  emptyAction?: ReactNode;
}) {
  const facts = findings.filter((finding) => finding.kind === "fact");
  const hypotheses = findings.filter((finding) => finding.kind === "hypothesis");
  const confidenceById = new Map(evidences.map((evidence) => [evidence.id, evidence.confidence]));

  return (
    <section className="rounded-2xl border border-line bg-surface p-4 md:p-6" aria-label="Hallazgos">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-[14px] font-semibold text-content-primary md:text-[15px]">Hallazgos</h2>
        <p className="text-[11px] text-content-muted md:text-[12px]">
          {facts.length} hecho{facts.length === 1 ? "" : "s"} · {hypotheses.length} hipótesis
        </p>
      </div>
      <p className="mb-3 text-[11px] leading-relaxed text-content-muted md:mb-5 md:text-[12px]">
        Los hechos citan su fuente y puntúan; las hipótesis se marcan y no puntúan.
      </p>

      {findings.length === 0 ? (
        <div className="flex flex-col items-center rounded-xl border border-dashed border-line-strong bg-elevated/40 px-6 py-10 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full border border-dashed border-line-strong text-content-muted" aria-hidden="true">
            <SparkleIcon className="h-5 w-5" />
          </div>
          <p className="mt-3 text-[13.5px] font-semibold text-content-primary">Sin hallazgos todavía</p>
          <p className="mt-1.5 max-w-md text-[12.5px] leading-relaxed text-content-secondary">
            El análisis extraerá hechos con cita, URL y fecha. Mientras no haya evidencia, nada se presenta como
            oportunidad.
          </p>
          {emptyAction ? <div className="mt-5">{emptyAction}</div> : null}
        </div>
      ) : (
        <div className="space-y-3 md:space-y-4">
          {findings.map((finding, index) => {
            const fact = finding.kind === "fact";
            const confidence = confidenceById.get(finding.evidence.id) ?? null;
            return (
              <article
                key={`${finding.kind}-${fact ? finding.signal : "hyp"}-${finding.evidence.id}-${index}`}
                aria-label={`Hallazgo ${index + 1}`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <FindingKindBadge kind={finding.kind} />
                  <span className="rounded-md border border-line bg-elevated px-2 py-0.5 text-[10px] font-medium text-content-secondary md:text-[11px]">
                    {fact ? SIGNAL_LABELS[finding.signal] : "No puntúa"}
                  </span>
                  {confidence !== null ? (
                    <span className="ml-auto text-[11px] tabular-nums text-content-muted">
                      Confianza {formatConfidence(confidence)}
                    </span>
                  ) : null}
                </div>
                <p className="mt-2.5 break-words text-[13px] leading-relaxed text-content-primary md:text-[13.5px]">
                  {finding.claim}
                </p>
                <Citation
                  quote={finding.evidence.quote}
                  sourceUrl={finding.evidence.sourceUrl}
                  observedAt={finding.evidence.observedAt}
                  evidenceId={finding.evidence.id}
                  accent={fact}
                  note={
                    fact
                      ? undefined
                      : "Inferencia comercial derivada del encaje. Sin cita de intención de compra."
                  }
                />
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
