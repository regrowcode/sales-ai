/**
 * Máquina de estados de ejecución (run).
 *
 * Estados: queued → running → completed | partial | failed
 *          queued → failed (aborto antes de arrancar)
 * Los estados terminales (completed/partial/failed) no se reabren.
 *
 * La base de datos impone esta misma máquina con un trigger (migración
 * 20261214140000_schema.sql); este módulo es la versión pura, determinista y
 * testeable sin infraestructura, y valida antes de tocar la red.
 */

import type { RunStatus } from "./types";

export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = [
  "completed",
  "partial",
  "failed",
];

export const ACTIVE_RUN_STATUSES: readonly RunStatus[] = ["queued", "running"];

/** Transiciones permitidas, de `from` a los estados alcanzables. */
const TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  queued: ["running", "failed"],
  running: ["completed", "partial", "failed"],
  completed: [],
  partial: [],
  failed: [],
};

export function isTerminal(status: RunStatus): boolean {
  return (TERMINAL_RUN_STATUSES as readonly string[]).includes(status);
}

export function isActive(status: RunStatus): boolean {
  return (ACTIVE_RUN_STATUSES as readonly string[]).includes(status);
}

export function isRunStatus(value: unknown): value is RunStatus {
  return (
    typeof value === "string" &&
    (["queued", "running", "completed", "partial", "failed"] as string[]).includes(
      value,
    )
  );
}

/**
 * Indica si la transición `from` → `to` es válida. `from === to` es un
 * no-op permitido (los updates idempotentes no fallan).
 */
export function canTransition(from: RunStatus, to: RunStatus): boolean {
  if (from === to) return true;
  return TRANSITIONS[from].includes(to);
}

/** Lanza `RunTransitionError` si la transición no es válida. */
export function assertTransition(from: RunStatus, to: RunStatus): void {
  if (canTransition(from, to)) return;
  if (isTerminal(from)) {
    throw new RunTransitionError(
      `la ejecución ya está en estado terminal "${from}" y no puede pasar a "${to}"`,
      from,
      to,
    );
  }
  throw new RunTransitionError(
    `transición inválida "${from}" → "${to}"`,
    from,
    to,
  );
}

export class RunTransitionError extends Error {
  readonly from: RunStatus;
  readonly to: RunStatus;

  constructor(message: string, from: RunStatus, to: RunStatus) {
    super(message);
    this.name = "RunTransitionError";
    this.from = from;
    this.to = to;
  }
}
