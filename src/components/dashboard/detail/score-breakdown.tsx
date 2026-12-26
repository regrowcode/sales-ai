/**
 * Desglose de la puntuación (mockup 04·a/04·c/04·d): los cuatro criterios con
 * puntos y explicación; total con lectura del umbral. Usa los tipos reales
 * de reg50-v1 (src/lib/analysis/rules). Server Component.
 */

import { CheckIcon } from "@/components/icons";
import type { AnalysisScoreReason } from "@/lib/dashboard/types";
import {
  SIGNAL_LABELS,
  SIGNAL_POINTS,
  UNACHIEVED_REASONS,
  type ScoreSignal,
} from "@/lib/ui/status";

const ORDER: ScoreSignal[] = ["intent", "fit", "evidence", "contact"];

function ReasonsLine({ signal, achieved, reason }: { signal: ScoreSignal; achieved: boolean; reason: string }) {
  return (
    <div
      className={`flex items-start gap-3.5 rounded-xl border p-4 ${
        achieved ? "border-line-subtle bg-elevated/50" : "border-dashed border-line-subtle bg-elevated/30"
      }`}
    >
      <span
        className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${
          achieved
            ? "border-accent-400/25 bg-accent-glow text-accent-300"
            : "border-line bg-inset text-content-muted"
        }`}
        aria-hidden="true"
      >
        {achieved ? <CheckIcon className="h-3.5 w-3.5" /> : <span className="h-[2px] w-3 rounded-full bg-current" />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-3">
          <p className="text-[13px] font-semibold text-content-primary">{SIGNAL_LABELS[signal]}</p>
          <span
            className={`font-mono text-[12px] font-semibold tabular-nums ${
              achieved ? "text-accent-300" : "text-content-muted"
            }`}
          >
            {achieved ? `+${SIGNAL_POINTS[signal]}` : `0/${SIGNAL_POINTS[signal]}`}
          </span>
        </div>
        <p className={`mt-1 text-[12px] leading-relaxed ${achieved ? "text-content-secondary" : "text-content-muted"}`}>
          {reason}
        </p>
      </div>
    </div>
  );
}

export function ScoreBreakdown({
  scoreReasons,
  score,
  scoreVersion,
}: {
  scoreReasons: readonly AnalysisScoreReason[];
  score: number | null;
  scoreVersion: string;
}) {
  const achieved = new Map(scoreReasons.map((reason) => [reason.signal, reason]));

  return (
    <section className="rounded-2xl border border-line bg-surface p-4 md:p-6" aria-label="Desglose de la puntuación">
      <div className="mb-3 flex items-center justify-between md:mb-5">
        <h2 className="text-[14px] font-semibold text-content-primary md:text-[15px]">
          Desglose de la puntuación
        </h2>
        <span className="rounded-md border border-line bg-elevated px-2 py-0.5 font-mono text-[10px] text-content-muted md:text-[11px]">
          {scoreVersion}
        </span>
      </div>

      {score === null ? (
        <div className="flex items-center gap-3 rounded-xl border border-dashed border-line-strong bg-elevated/40 p-5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-dashed border-line-strong text-content-muted" aria-hidden="true">
            <span className="font-mono text-[13px] font-semibold text-content-muted">—</span>
          </span>
          <div>
            <p className="text-[13.5px] font-medium text-content-primary">Todavía no hay puntuación</p>
            <p className="mt-1 text-[12px] leading-relaxed text-content-secondary">
              Ejecuta el análisis para extraer evidencias de su dominio y calcular los cuatro criterios:
              intención 40 · encaje 30 · evidencia 20 · vía de contacto 10.
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-2 md:space-y-3">
          {ORDER.map((signal) => {
            const reason = achieved.get(signal);
            return (
              <ReasonsLine
                key={signal}
                signal={signal}
                achieved={reason !== undefined}
                reason={reason?.reason ?? UNACHIEVED_REASONS[signal]}
              />
            );
          })}
          <div
            className={`flex items-center justify-between rounded-xl border px-4 py-3 ${
              score >= 70 ? "border-accent-400/20 bg-accent-glow" : "border-warn-400/20 bg-warn-400/10"
            }`}
          >
            <p className={`text-[12px] font-medium md:text-[13px] ${score >= 70 ? "text-accent-300" : "text-warn-300"}`}>
              {score >= 70 ? "Total" : "Total — no alcanza el umbral de borrador"}
            </p>
            <p
              className={`font-mono text-[13px] font-semibold tabular-nums md:text-[15px] ${
                score >= 70 ? "text-accent-300" : "text-warn-300"
              }`}
            >
              {score}/100
            </p>
          </div>
        </div>
      )}

      <p className="mt-4 text-[11.5px] leading-relaxed text-content-muted">
        Sin evidencia suficiente, el prospecto queda marcado como pendiente y no genera borrador. El análisis es
        idempotente: repetirlo no duplica datos.
      </p>
    </section>
  );
}
