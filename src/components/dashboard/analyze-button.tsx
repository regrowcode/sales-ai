"use client";

/**
 * "Analizar ahora" / "Volver a analizar" (mockup 02 fila nueva, 04): Server
 * Action `analyzeProspect({ prospectId, idempotencyKey })`. Análisis
 * idempotente: repetirlo con otra clave no duplica datos. Nunca envía nada.
 *
 * Resultado y error se renderizan EN LÍNEA junto al botón y se anuncian con
 * `role="status"` / `role="alert"`: no dependen de un toast efímero. El
 * botón permanece montado durante todo el flujo (la fila delega en esta isla
 * el contenido de su celda de acciones), así el foco no se pierde cuando
 * `router.refresh()` actualiza la fila (score/estado) alrededor.
 *
 * Cuando el prospecto no es analizable y no hay resultado local, la isla
 * renderiza el enlace al detalle — así una misma fila nunca intercambia
 * botón↔enlace por debajo del foco del usuario.
 */

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BoltIcon, ChevronRightIcon, RefreshIcon } from "@/components/icons";
import { buttonClasses } from "@/components/ui/button";
import { describeActionError } from "@/lib/ui/action-errors";
import { prospectHref } from "@/lib/ui/hrefs";
import { analyzeProspect } from "@/lib/dashboard/actions";

type Outcome =
  | { kind: "done"; score: number | null; draftId: string | null }
  | { kind: "error"; code: string }
  | null;

const FOCUS_RING =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400";

export function AnalyzeButton({
  prospectId,
  prospectName,
  analyzable,
  analyzed = false,
  variant = "primary",
  compact = false,
  context = "cell",
}: {
  prospectId: string;
  /** Para el aria-label del enlace al detalle. */
  prospectName: string;
  /** ¿Puede analizarse esta fila ahora (nuevo y sin puntuación)? */
  analyzable: boolean;
  /** Etiqueta inicial del botón extendido (detalle ya analizado). */
  analyzed?: boolean;
  variant?: "primary" | "secondary";
  compact?: boolean;
  /**
   * "cell" (tabla): la isla renderiza el enlace al detalle cuando la fila no
   * es analizable. "card" (tarjeta móvil): la tarjeta entera ya es un enlace
   * superpuesto, así que la isla no renderiza nada duplicado — pero sigue
   * montada para conservar el foco tras `router.refresh()`.
   */
  context?: "cell" | "card";
}) {
  const router = useRouter();
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [pending, startTransition] = useTransition();

  function analyze() {
    if (pending) return;
    const idempotencyKey = `web-${crypto.randomUUID()}`;
    startTransition(async () => {
      const result = await analyzeProspect({ prospectId, idempotencyKey });
      if (result.ok) {
        setOutcome({ kind: "done", score: result.data.score, draftId: result.data.draftId });
        router.refresh();
        return;
      }
      if (result.code === "UNAUTHORIZED") {
        router.replace("/acceso");
        return;
      }
      setOutcome({ kind: "error", code: result.code });
    });
  }

  // Fila no analizable y sin resultado local: nada que hacer aquí.
  if (!analyzable && outcome === null && compact) {
    if (context === "card") return null;
    return (
      <Link
        href={prospectHref(prospectId)}
        className={`inline-flex h-11 w-11 items-center justify-center rounded-lg border border-line bg-elevated text-content-muted transition-colors hover:border-accent-400/50 hover:text-accent-300 md:h-8 md:w-8 ${FOCUS_RING}`}
        aria-label={`Ver detalle de ${prospectName}`}
      >
        <ChevronRightIcon className="h-4 w-4" />
      </Link>
    );
  }

  const detailLink = (
    <Link
      href={prospectHref(prospectId)}
      className={`inline-flex h-11 items-center rounded-lg border border-line-strong bg-elevated px-3 text-[12px] font-medium text-content-primary transition-colors hover:border-accent-400/50 hover:text-accent-300 md:h-8 ${FOCUS_RING}`}
    >
      Ver detalle
      <ChevronRightIcon className="h-3.5 w-3.5" />
    </Link>
  );

  const resultArea = (() => {
    if (outcome === null || pending) return null;
    if (outcome.kind === "done") {
      return (
        <p
          role="status"
          className="text-[11px] leading-relaxed text-content-secondary"
        >
          {outcome.score === null ? (
            <>
              <span className="font-medium text-warn-300">Sin evidencia suficiente.</span> Queda como pendiente;
              reanaliza con una clave nueva cuando quieras.
            </>
          ) : outcome.draftId !== null ? (
            <>
              <span className="font-medium text-accent-300">Análisis completado — puntuación {outcome.score}/100.</span>{" "}
              Revisa hallazgos y borrador en el detalle.
            </>
          ) : (
            // Sin draftId del contrato NO se menciona el borrador: un 50/100
            // (o cualquier score bajo el umbral 70) no genera borrador y la
            // existencia jamás se infiere de la puntuación (criterio QA).
            <>
              <span className="font-medium text-accent-300">Análisis completado — puntuación {outcome.score}/100.</span>{" "}
              Revisa el resultado y las evidencias en el detalle.
            </>
          )}
        </p>
      );
    }
    const copy = describeActionError(outcome.code);
    return (
      <p role="alert" className="text-[11px] leading-relaxed">
        <span className="font-medium text-danger-300">{copy.title}.</span>{" "}
        <span className="text-content-secondary">{copy.detail}</span>
      </p>
    );
  })();

  if (compact) {
    const cell = (
      <div className="flex flex-col items-end gap-1.5">
        <div className="flex items-center gap-2">
          {outcome?.kind === "done" ? detailLink : null}
          {/*
            Foco estable (criterio QA): el botón NUNCA se deshabilita durante
            pending (un botón disabled pierde el foco en el navegador). La
            reentrada se bloquea con el guard `if (pending) return` y
            `aria-busy`; la idempotencia real la garantiza el servidor.
          */}
          <button
            type="button"
            onClick={analyze}
            aria-busy={pending || undefined}
            aria-label={
              pending
                ? "Analizando"
                : outcome?.kind === "error"
                  ? `Reintentar análisis de ${prospectName}`
                  : `Analizar ${prospectName}`
            }
            className={`inline-flex h-11 items-center gap-1.5 rounded-lg border px-3 text-[12px] font-medium transition-colors md:h-8 ${FOCUS_RING} ${
              outcome?.kind === "error"
                ? "border-danger-400/30 text-danger-300 hover:bg-danger-500/10"
                : "border-line-strong bg-elevated text-accent-300 hover:border-accent-400/50"
            } ${pending ? "cursor-wait opacity-70" : ""}`}
          >
            {pending ? (
              <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-accent-300/30 border-t-accent-300" aria-hidden="true" />
            ) : outcome?.kind === "error" ? (
              <RefreshIcon className="h-3.5 w-3.5" />
            ) : (
              <BoltIcon className="h-3.5 w-3.5" />
            )}
            {pending ? "Analizando…" : outcome?.kind === "error" ? "Reintentar" : "Analizar"}
          </button>
        </div>
        {resultArea}
      </div>
    );
    // En tarjeta móvil el bloque lleva su propio divisor; en celda de tabla va suelto.
    return context === "card" ? (
      <div className="pointer-events-auto relative z-10 mt-3 border-t border-line-subtle pt-3">{cell}</div>
    ) : (
      cell
    );
  }

  // Variante extendida (cabecera del detalle): resultado en línea bajo el botón.
  // Sin `disabled` durante pending por la misma razón de foco estable.
  return (
    <div className="flex flex-col items-start gap-2 md:items-end">
      <div className="flex flex-wrap items-center gap-2">
        {outcome?.kind === "done" ? detailLink : null}
        <button
          type="button"
          onClick={analyze}
          aria-busy={pending || undefined}
          className={`${buttonClasses(
            analyzed || outcome?.kind === "done" ? "secondary" : variant,
          )} shrink-0 ${pending ? "cursor-wait opacity-80" : ""}`}
        >
          {pending ? (
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-accent-on/30 border-t-accent-on" aria-hidden="true" />
          ) : analyzed || outcome?.kind === "done" ? (
            <RefreshIcon className="h-4 w-4" />
          ) : (
            <BoltIcon className="h-4 w-4" />
          )}
          {pending
            ? "Analizando…"
            : outcome?.kind === "error"
              ? "Reintentar análisis"
              : analyzed || outcome?.kind === "done"
                ? "Volver a analizar"
                : "Analizar ahora"}
        </button>
      </div>
      {resultArea}
    </div>
  );
}
