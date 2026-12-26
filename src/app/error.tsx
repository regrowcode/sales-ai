"use client";

/**
 * Límite de error de ruta (tokens.md §6 «Error»): degradación visible con
 * código genérico y Reintentar. Nunca se muestra el mensaje crudo del error
 * (podría contener detalles internos): solo copys fijos.
 */

import { AlertIcon, RefreshIcon } from "@/components/icons";
import { buttonClasses } from "@/components/ui/button";
import { GENERIC } from "@/lib/ui/action-errors";

export default function RouteError({ reset }: { error: unknown; reset: () => void }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-6 text-center">
      <div className="w-full max-w-md rounded-2xl border border-dashed border-line-strong bg-surface px-8 py-10">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border border-danger-400/25 bg-danger-500/10 text-danger-300">
          <AlertIcon className="h-6 w-6" />
        </div>
        <h1 className="mt-4 text-[16px] font-semibold text-content-primary">{GENERIC.UNAVAILABLE.title}</h1>
        <p className="mt-2 text-[13px] leading-relaxed text-content-secondary">
          {GENERIC.UNAVAILABLE.detail} Si persiste, revisa el estado de las ejecuciones.
        </p>
        <button type="button" onClick={reset} className={`${buttonClasses("primary", "md")} mt-6`}>
          <RefreshIcon className="h-4 w-4" />
          Reintentar
        </button>
      </div>
    </main>
  );
}
