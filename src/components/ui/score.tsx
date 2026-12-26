/**
 * Puntuación (design/tokens.md §2.3): barra de 4 segmentos (intención ·
 * encaje · vía de contacto · evidencia) y anillo conic-gradient. Componentes
 * puros para Server y Client Components.
 *
 * La barra y los puntos de señales consumen las señales oficiales del
 * contrato (`ProspectSignals`): los tres criterios acreditados por la fila
 * y el cuarto segmento (evidencia) derivado de la regla reg50-v1
 * (evidencia fundamentada cuando hay intención o encaje).
 */

import { SIGNAL_LABELS, segmentsFromSignals, scoreTier, type ProspectSignalsView } from "@/lib/ui/status";

/** Barra de segmentos de la lista y tarjetas móviles. */
export function ScoreBar({
  signals,
  compact = false,
}: {
  signals: ProspectSignalsView | null;
  compact?: boolean;
}) {
  const segments = segmentsFromSignals(signals);
  const title = segments.map(({ signal }) => SIGNAL_LABELS[signal]).join(" · ");
  return (
    <div className="flex gap-1" title={`Criterios: ${title}`} aria-hidden="true">
      {segments.map(({ signal, achieved }) => (
        <span
          key={signal}
          className={`${compact ? "h-1.5 w-3" : "h-1.5 w-4"} rounded-full ${
            achieved ? "bg-accent-400" : "bg-line-strong"
          }`}
        />
      ))}
    </div>
  );
}

/** Puntos de señales (columna "Señales" de la tabla): 3 criterios oficiales. */
export function SignalDots({ signals }: { signals: ProspectSignalsView | null }) {
  const s = signals ?? { intent: false, fit: false, contact: false };
  const dots = [
    { label: SIGNAL_LABELS.intent, achieved: s.intent },
    { label: SIGNAL_LABELS.fit, achieved: s.fit },
    { label: SIGNAL_LABELS.contact, achieved: s.contact },
  ];
  return (
    <div className="flex items-center gap-1.5" aria-hidden="true">
      {dots.map(({ label, achieved }) => (
        <span
          key={label}
          className={`h-2 w-2 rounded-full ${achieved ? "bg-accent-400" : "bg-[#2A3431]"}`}
          title={achieved ? label : `Sin ${label.toLowerCase()}`}
        />
      ))}
    </div>
  );
}

const TIER_COLORS = {
  accent: "#34D399",
  warn: "#FBBF24",
  pending: "#27312E",
} as const;

/**
 * Anillo de puntuación (conic-gradient + máscara). Dashed y "—" cuando la
 * puntuación es null (pendiente sin evidencia suficiente).
 */
export function ScoreRing({
  score,
  size = "md",
  inner = "bg-base",
}: {
  score: number | null;
  size?: "sm" | "md";
  inner?: "bg-base" | "bg-surface";
}) {
  const tier = scoreTier(score);
  const dims = size === "md" ? "h-24 w-24" : "h-16 w-16";
  const inset = size === "md" ? "inset-[9px]" : "inset-[7px]";
  const numberSize = size === "md" ? "text-[26px]" : "text-[17px]";
  const label = score === null ? "Puntuación pendiente" : `Puntuación ${score} de 100`;

  if (score === null) {
    return (
      <div
        className={`relative ${dims} rounded-full border-2 border-dashed border-line-strong`}
        role="img"
        aria-label={label}
      >
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <p className={`font-mono ${numberSize} font-semibold leading-none tabular-nums text-content-muted`}>—</p>
          <p className="mt-1 text-[9px] font-medium uppercase tracking-[0.06em] text-content-muted">de 100</p>
        </div>
      </div>
    );
  }

  const color = TIER_COLORS[tier];
  return (
    <div className={`relative ${dims}`} role="img" aria-label={label}>
      <div
        className="absolute inset-0 rounded-full"
        style={{ background: `conic-gradient(${color} 0% ${score}%, #27312E ${score}% 100%)` }}
      />
      <div className={`absolute ${inset} rounded-full ${inner}`} />
      <div className={`absolute ${inset} flex flex-col items-center justify-center`}>
        <p
          className={`font-mono ${numberSize} font-semibold leading-none tabular-nums ${
            tier === "accent" ? "text-accent-300" : "text-warn-300"
          }`}
        >
          {score}
        </p>
        <p className={`mt-1 ${size === "md" ? "text-[10px]" : "text-[8px]"} font-medium uppercase tracking-[0.08em] text-content-muted`}>
          de 100
        </p>
      </div>
    </div>
  );
}
