/**
 * Vistas de estados y etiquetas del panel (REG-51). Copys fijos del
 * glosario ES de design/tokens.md §8: nunca solo color, siempre texto + punto.
 */

import type { DraftStatus, ProspectStatus, RunStatus } from "@/lib/domain/types";

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  queued: "En cola",
  running: "En curso",
  completed: "Completada",
  partial: "Parcial",
  failed: "Fallida",
};

export const PROSPECT_STATUS_LABELS: Record<ProspectStatus, string> = {
  new: "Nuevo",
  scored: "Puntuado",
  pending_review: "Por revisar",
  dismissed: "Descartado",
};

export const DRAFT_STATUS_LABELS: Record<DraftStatus, string> = {
  pending_review: "Pendiente de revisión",
  approved: "Aprobado",
  rejected: "Rechazado",
};

/** Señales de puntuación (reg50-v1): intención 40 · encaje 30 · evidencia 20 · contacto 10. */
export type ScoreSignal = "intent" | "fit" | "evidence" | "contact";

/** Tipos de señal de la evidencia persistida (dominio REG-48). */
export const SIGNAL_KIND_LABELS: Record<"intent" | "fact", string> = {
  intent: "Intención",
  fact: "Hecho",
};

export const SIGNAL_LABELS: Record<ScoreSignal, string> = {
  intent: "Intención",
  fit: "Encaje",
  evidence: "Evidencia",
  contact: "Vía de contacto",
};

export const SIGNAL_POINTS: Record<ScoreSignal, number> = {
  intent: 40,
  fit: 30,
  evidence: 20,
  contact: 10,
};

/** Umbral experimental de borrador (REG-50, inclusive). */
export const DRAFT_THRESHOLD = 70;

export type ScoreTier = "accent" | "warn" | "pending";

/** Clasificación de puntuación (tokens.md §2.3): ≥70 acento, 40–69 aviso, null pendiente. */
export function scoreTier(score: number | null): ScoreTier {
  if (score === null) return "pending";
  return score >= DRAFT_THRESHOLD ? "accent" : "warn";
}

/** Señales oficiales por fila (contrato del backend, derivadas de score_reasons). */
export interface ProspectSignalsView {
  intent: boolean;
  fit: boolean;
  contact: boolean;
}

/**
 * Segmentos de la barra de puntuación desde las señales oficiales de la fila.
 * El cuarto segmento (Evidencia) sigue la regla reg50-v1: existe criterio de
 * evidencia cuando hay intención o encaje fundamentados — mismo dato subyacente,
 * sin inventar señales.
 */
export function segmentsFromSignals(signals: ProspectSignalsView | null): {
  signal: ScoreSignal;
  achieved: boolean;
}[] {
  const s = signals ?? { intent: false, fit: false, contact: false };
  const evidence = s.intent || s.fit;
  return [
    { signal: "intent", achieved: s.intent },
    { signal: "fit", achieved: s.fit },
    { signal: "contact", achieved: s.contact },
    { signal: "evidence", achieved: evidence },
  ];
}

/**
 * Segmentos desde los motivos del análisis oficial (detalle, reg50-v1).
 * Solo cuentan las señales conocidas: motivos con otras etiquetas no
 * encienden segmentos.
 */
export function scoreSegments(
  reasons: readonly { signal: string }[] | null,
): { signal: ScoreSignal; achieved: boolean }[] {
  const known = new Set<string>(["intent", "fit", "evidence", "contact"]);
  const achieved = new Set(
    (reasons ?? []).map(({ signal }) => signal).filter((signal) => known.has(signal)),
  );
  return (["intent", "fit", "contact", "evidence"] as const).map((signal) => ({
    signal,
    achieved: achieved.has(signal),
  }));
}

/** Etiqueta de criterio con puntos ganados ("+40") o máximos no logrados ("0/40"). */
export function criterionValue(signal: ScoreSignal, achieved: boolean): string {
  return achieved ? `+${SIGNAL_POINTS[signal]}` : `0/${SIGNAL_POINTS[signal]}`;
}

/** Explicación de criterio no logrado (mockup 04·c/04·d). */
export const UNACHIEVED_REASONS: Record<ScoreSignal, string> = {
  intent: "Sin señal verificable de búsqueda activa.",
  fit: "Sin encaje verificado con el segmento experimental.",
  evidence: "Sin hechos con cita, URL y fecha de observación.",
  contact: "Sin formulario comercial público detectado en el dominio propio.",
};
