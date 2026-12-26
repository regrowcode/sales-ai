/**
 * Pill de estado (design/tokens.md §2.3 y §6): punto + texto con color por
 * dominio. Nunca solo color: siempre texto legible (accesibilidad §10).
 * Componente puro, usable en Server y Client Components.
 */

import type { ReactNode } from "react";
import type { DraftStatus, ProspectStatus, RunStatus } from "@/lib/domain/types";
import { DRAFT_STATUS_LABELS, PROSPECT_STATUS_LABELS, RUN_STATUS_LABELS } from "@/lib/ui/status";
import { CheckIcon } from "@/components/icons";

type PillTone = "accent" | "info" | "warn" | "danger" | "danger-soft" | "muted";

const TONE_CLASSES: Record<PillTone, string> = {
  accent:
    "border-accent-400/25 bg-accent-glow text-accent-300",
  info: "border-info-400/25 bg-info-400/10 text-info-300",
  warn: "border-warn-400/25 bg-warn-400/10 text-warn-300",
  danger: "border-danger-400/25 bg-danger-400/10 text-danger-300",
  "danger-soft": "border-danger-400/20 bg-danger-500/10 text-danger-300",
  muted: "border-line bg-elevated text-content-secondary",
};

const DOT_CLASSES: Record<PillTone, string> = {
  accent: "bg-accent-400",
  info: "bg-info-400",
  warn: "bg-warn-400",
  danger: "bg-danger-400",
  "danger-soft": "bg-danger-400/70",
  muted: "bg-content-muted",
};

const RUN_TONES: Record<RunStatus, PillTone> = {
  queued: "muted",
  running: "info",
  completed: "accent",
  partial: "warn",
  failed: "danger",
};

const PROSPECT_TONES: Record<ProspectStatus, PillTone> = {
  new: "info",
  scored: "accent",
  pending_review: "warn",
  dismissed: "danger-soft",
};

const DRAFT_TONES: Record<DraftStatus, PillTone> = {
  pending_review: "warn",
  approved: "accent",
  rejected: "danger-soft",
};

function Pill({
  tone,
  label,
  pulse = false,
  check = false,
}: {
  tone: PillTone;
  label: string;
  pulse?: boolean;
  check?: boolean;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${TONE_CLASSES[tone]}`}
    >
      {check ? (
        <CheckIcon className="h-3 w-3" />
      ) : (
        <span
          className={`h-1.5 w-1.5 rounded-full ${DOT_CLASSES[tone]}${pulse ? " animate-pulse-soft" : ""}`}
        />
      )}
      {label}
    </span>
  );
}

export function RunStatusPill({ status }: { status: RunStatus }) {
  return (
    <Pill
      tone={RUN_TONES[status]}
      label={RUN_STATUS_LABELS[status]}
      pulse={status === "running"}
    />
  );
}

export function ProspectStatusPill({ status }: { status: ProspectStatus }) {
  return <Pill tone={PROSPECT_TONES[status]} label={PROSPECT_STATUS_LABELS[status]} />;
}

/**
 * Estado del borrador. `compact` usa la etiqueta corta de la tabla
 * ("Pendiente", "Aprobado"); por defecto usa la del panel de detalle.
 */
export function DraftStatusPill({
  status,
  compact = false,
}: {
  status: DraftStatus;
  compact?: boolean;
}) {
  const label = compact
    ? status === "pending_review"
      ? "Pendiente"
      : DRAFT_STATUS_LABELS[status]
    : DRAFT_STATUS_LABELS[status];
  return <Pill tone={DRAFT_TONES[status]} label={label} check={status === "approved"} />;
}

/** Chip de umbral de borrador: "Supera el umbral" / "Por debajo del umbral". */
export function ThresholdPill({ score }: { score: number | null }) {
  if (score === null) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-elevated px-2 py-0.5 text-[11px] font-medium text-content-muted">
        <span className="h-1.5 w-1.5 rounded-full bg-content-muted" />
        Aún sin análisis
      </span>
    );
  }
  if (score >= 70) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-accent-400/25 bg-accent-glow px-2 py-0.5 text-[11px] font-medium text-accent-300">
        <span className="h-1.5 w-1.5 rounded-full bg-accent-400" />
        Supera el umbral
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-warn-400/25 bg-warn-400/10 px-2 py-0.5 text-[11px] font-medium text-warn-300">
      <span className="h-1.5 w-1.5 rounded-full bg-warn-400" />
      Por debajo del umbral
    </span>
  );
}

/** Badge HECHO / HIPÓTESIS de los hallazgos (hecho ≠ hipótesis). */
export function FindingKindBadge({ kind }: { kind: "fact" | "hypothesis" }) {
  const fact = kind === "fact";
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.06em] ${
        fact ? "border-accent-400/25 bg-accent-glow text-accent-300" : "border-warn-400/25 bg-warn-400/10 text-warn-300"
      }`}
    >
      {fact ? "Hecho" : "Hipótesis"}
    </span>
  );
}

/** Chip mono de código de error/estado (UNAVAILABLE, RATE_LIMITED…). */
export function CodeChip({ code, tone = "danger" }: { code: string; tone?: "danger" | "warn" | "muted" }) {
  const tones = {
    danger: "border-danger-400/25 bg-danger-400/10 text-danger-300",
    warn: "border-warn-400/25 bg-warn-400/10 text-warn-300",
    muted: "border-line bg-elevated text-content-muted",
  } as const;
  return (
    <span className={`inline-flex items-center rounded-md border px-2 py-1 font-mono text-[11px] ${tones[tone]}`}>
      {code}
    </span>
  );
}

/** Delta de KPI ("+6 hoy") u otro chip pequeño de contexto. */
export function DeltaChip({ children, tone = "accent" }: { children: ReactNode; tone?: "accent" | "info" }) {
  const tones = {
    accent: "border-accent-400/25 bg-accent-glow text-accent-300",
    info: "border-info-400/25 bg-info-400/10 text-info-300",
  } as const;
  return (
    <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${tones[tone]}`}>
      {children}
    </span>
  );
}
