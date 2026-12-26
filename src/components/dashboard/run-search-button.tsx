"use client";

/**
 * "Iniciar búsqueda" (mockup 02/03/06): ejecución manual de la campaña activa
 * vía Server Action `runProspectSearch({ campaignId, idempotencyKey })`.
 * Clave de idempotencia generada en el clic (crypto.randomUUID). El doble clic
 * no dispara dos ejecuciones: el botón queda deshabilitado mientras pending y
 * la clave es única por intención.
 */

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { PlayIcon } from "@/components/icons";
import { buttonClasses } from "@/components/ui/button";
import { Toast, useToast } from "@/components/ui/toast";
import { describeActionError } from "@/lib/ui/action-errors";
import { runProspectSearch } from "@/lib/dashboard/actions";

export function RunSearchButton({
  campaignId,
  disabledReason,
  iconOnly = false,
  label = "Iniciar búsqueda",
}: {
  campaignId: string | null;
  /** P. ej. "Sin campaña activa habilitada". null = habilitado. */
  disabledReason: string | null;
  iconOnly?: boolean;
  /** Etiqueta del botón extendido (CTA de estados vacíos). */
  label?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const { toast, show, dismiss } = useToast();

  function run() {
    if (pending || campaignId === null) return;
    const idempotencyKey = `web-${crypto.randomUUID()}`;
    startTransition(async () => {
      const result = await runProspectSearch({ campaignId, idempotencyKey });
      if (result.ok) {
        show({
          tone: "success",
          title: "Búsqueda iniciada",
          detail: "La ejecución aparecerá en la pestaña Ejecuciones.",
        });
        router.refresh();
        return;
      }
      if (result.code === "UNAUTHORIZED") {
        router.replace("/acceso");
        return;
      }
      show({ tone: "error", ...describeActionError(result.code) });
    });
  }

  const disabledByCampaign = campaignId === null;

  return (
    <>
      <button
        type="button"
        onClick={run}
        disabled={disabledByCampaign}
        aria-busy={pending || undefined}
        aria-label={iconOnly ? label : undefined}
        title={disabledReason ?? undefined}
        className={
          iconOnly
            ? `inline-flex h-11 w-11 items-center justify-center rounded-lg bg-accent-500 text-accent-on shadow-glow transition hover:bg-accent-400 active:bg-accent-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400 disabled:cursor-wait disabled:opacity-80 ${pending ? "cursor-wait opacity-80" : ""}`
            : `${buttonClasses("primary", "md")} ${pending ? "cursor-wait opacity-80" : ""}`
        }
      >
        {pending ? (
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-accent-on/30 border-t-accent-on" aria-hidden="true" />
        ) : (
          <PlayIcon className="h-4 w-4" />
        )}
        {iconOnly ? null : pending ? "Iniciando búsqueda…" : label}
      </button>
      <Toast toast={toast} onDismiss={dismiss} />
    </>
  );
}
