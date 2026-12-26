"use client";

/**
 * Panel de borrador (mockup 04·a y 05·a–05·d). Copia manual al portapapeles
 * con fallback si el navegador lo bloquea; revisión owner-only vía
 * `reviewDraft({ draftId, decision })`. Ningún estado envía mensajes: el
 * prefijo [BORRADOR SINTÉTICO · NO ENVIAR] es parte del cuerpo y la revisión
 * solo registra la decisión.
 *
 * Nota de contrato: `reviewDraft` solo acepta "approved" | "rejected"
 * (contrato técnico aprobado), así que los botones Deshacer/Reabrir del
 * mockup no se implementan como tercera transición.
 */

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertIcon, CheckIcon, ClipboardIcon, CloseIcon, InfoIcon } from "@/components/icons";
import { buttonClasses } from "@/components/ui/button";
import { DraftStatusPill } from "@/components/ui/status-pill";
import { Toast, useToast } from "@/components/ui/toast";
import { CLIPBOARD_ERROR, describeActionError } from "@/lib/ui/action-errors";
import { copyToClipboard, selectElementText } from "@/lib/ui/clipboard";
import { formatStamp } from "@/lib/ui/format";
import { reviewDraft } from "@/lib/dashboard/actions";

const DRAFT_PREFIX = "[BORRADOR SINTÉTICO · NO ENVIAR]";

/** Props estructurales (dominio real): las páginas adaptan los DTO del backend. */
export interface DraftPanelData {
  id: string;
  status: "pending_review" | "approved" | "rejected";
  body: string;
  createdAt: string;
  updatedAt: string;
}

/** Divide el cuerpo en líneas de prefijo + párrafos, sin HTML ni markdown. */
function draftParagraphs(body: string): { prefix: boolean; text: string }[] {
  return body
    .split(/\n+/u)
    .map((text) => text.trim())
    .filter((text) => text.length > 0)
    .map((text) => ({ prefix: text.startsWith(DRAFT_PREFIX), text }));
}

export function DraftReviewPanel({
  draft,
  evidenceCount,
  isOwner,
  now = new Date().toISOString(),
}: {
  draft: DraftPanelData;
  evidenceCount: number;
  isOwner: boolean;
  now?: string;
}) {
  const router = useRouter();
  const bodyRef = useRef<HTMLDivElement>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [copyPending, setCopyPending] = useState(false);
  const [reviewPending, setReviewPending] = useState<"approved" | "rejected" | null>(null);
  const [, startReview] = useTransition();
  const { toast, show, dismiss } = useToast();

  const paragraphs = draftParagraphs(draft.body);
  const prefixDim = draft.status === "approved" ? "text-warn-300/80" : draft.status === "rejected" ? "text-content-muted" : "text-warn-300";
  const bodyText = draft.status === "rejected" ? "text-content-muted" : "text-content-secondary";
  const cardBorder =
    draft.status === "approved"
      ? "border-accent-400/25"
      : draft.status === "rejected"
        ? "border-line opacity-90"
        : "border-warn-400/25";

  async function copy() {
    if (copyPending) return;
    setCopyPending(true);
    const ok = await copyToClipboard(draft.body);
    setCopyPending(false);
    if (ok) {
      setCopyFailed(false);
      show({
        tone: "success",
        title: "Borrador copiado al portapapeles",
        detail: "Pégalo en tu correo y envíalo manualmente.",
      });
      return;
    }
    // Fallback manual (05·d): selecciona el texto para Ctrl+C / ⌘C.
    setCopyFailed(true);
    if (bodyRef.current) selectElementText(bodyRef.current);
    show({ tone: "error", ...CLIPBOARD_ERROR });
  }

  function review(decision: "approved" | "rejected") {
    // Guard completo: solo owner, solo borrador PENDIENTE y sin decisión en
    // vuelo. Un borrador terminal (approved/rejected) ya no es revisable
    // (contrato REG-50: reviewDraft aplica a borradores pendientes); la
    // defensa en profundidad del handler evita cualquier llamada residual.
    if (!isOwner || draft.status !== "pending_review" || reviewPending !== null) return;
    setReviewPending(decision);
    startReview(async () => {
      const result = await reviewDraft({ draftId: draft.id, decision });
      setReviewPending(null);
      if (result.ok) {
        show({
          tone: "success",
          title: decision === "approved" ? "Borrador aprobado" : "Borrador descartado",
          detail: "La decisión queda registrada; no se envía nada.",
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

  // Nota terminal SIN atribución: la vista oficial no expone quién revisó,
  // y atribuirlo al visor actual sería inventar datos.
  const reviewNote =
    draft.status === "approved"
      ? `Aprobado ${formatStamp(draft.updatedAt, now)}. La aprobación solo registra la decisión: copia y envía manualmente cuando quieras.`
      : draft.status === "rejected"
        ? `Descartado ${formatStamp(draft.updatedAt, now)}. El borrador se conserva archivado y el prospecto pasa a «Por revisar».`
        : null;

  return (
    <section className={`rounded-2xl border bg-surface p-4 md:p-6 ${cardBorder}`} aria-label="Borrador de contacto">
      <div className="flex flex-wrap items-center justify-between gap-2 md:gap-3">
        <div className="flex items-center gap-2.5">
          {draft.status === "pending_review" ? (
            <AlertIcon className="h-4 w-4 text-warn-300" />
          ) : null}
          <h2 className="text-[14px] font-semibold text-content-primary md:text-[15px]">Borrador de contacto</h2>
          <DraftStatusPill status={draft.status} />
        </div>
        <p className="text-[11px] text-content-muted md:text-[12px]">
          {evidenceCount > 0
            ? `Basado en ${evidenceCount} evidencia${evidenceCount === 1 ? "" : "s"} citada${evidenceCount === 1 ? "" : "s"} · `
            : ""}
          generado {formatStamp(draft.createdAt, now)}
        </p>
      </div>

      {reviewNote ? (
        <div
          className={`mt-3 flex items-start gap-3 rounded-lg border px-3.5 py-3 ${
            draft.status === "approved" ? "border-accent-400/20 bg-accent-glow" : "border-line-subtle bg-elevated/60"
          }`}
        >
          {draft.status === "approved" ? (
            <InfoIcon className="mt-0.5 h-4 w-4 shrink-0 text-accent-300" />
          ) : (
            <InfoIcon className="mt-0.5 h-4 w-4 shrink-0 text-content-muted" />
          )}
          <p className="text-[12px] leading-relaxed text-content-secondary">{reviewNote}</p>
        </div>
      ) : (
        <p className="mt-3 rounded-lg border border-warn-400/25 bg-warn-400/10 px-3.5 py-2.5 text-[12px] leading-relaxed text-content-secondary">
          El MVP no envía mensajes: copia el texto y envíalo manualmente desde tu correo.
        </p>
      )}

      {copyFailed ? (
        <div className="mt-3 flex items-start gap-3 rounded-lg border border-danger-400/30 bg-danger-500/10 px-4 py-3" role="alert">
          <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-danger-300" />
          <div>
            <p className="text-[13px] font-semibold text-danger-300">{CLIPBOARD_ERROR.title}</p>
            <p className="mt-0.5 text-[12px] leading-relaxed text-content-secondary">{CLIPBOARD_ERROR.detail}</p>
          </div>
        </div>
      ) : null}

      {/*
        El cuerpo es texto plano del dominio: se renderiza como nodos de texto
        (sin dangerouslySetInnerHTML) para que ningún contenido recuperado
        pueda inyectar HTML.
      */}
      <div
        ref={bodyRef}
        className="mt-3 rounded-xl border border-line bg-inset p-3.5 md:p-5"
        aria-label="Cuerpo del borrador"
      >
        <div className="space-y-2.5 text-[13px] leading-relaxed md:space-y-3 md:text-[13.5px]">
          {paragraphs.map(({ prefix, text }, index) => (
            <p
              key={index}
              className={
                prefix
                  ? `font-mono text-[11px] font-semibold uppercase tracking-[0.04em] md:text-[12px] ${prefixDim}`
                  : `${bodyText} break-words${copyFailed && index === 1 ? " rounded bg-accent-400/15 px-1 text-content-primary" : ""}`
              }
            >
              {text}
            </p>
          ))}
        </div>
      </div>

      {/*
        Acciones: la copia existe en TODOS los estados (manual, sin envío).
        Aprobar/Descartar SOLO en pending_review: en estados terminales no se
        ofrecen decisiones no permitidas por el contrato (approved/rejected
        no vuelven a revisarse desde el panel).
      */}
      {draft.status === "pending_review" ? (
        <div className="mt-3 grid gap-2 md:mt-4 md:grid-cols-2 md:gap-3">
          <button type="button" onClick={copy} disabled={copyPending} className={buttonClasses("primary", "lg")}>
            {copyPending ? (
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-accent-on/30 border-t-accent-on" aria-hidden="true" />
            ) : (
              <ClipboardIcon className="h-4 w-4" />
            )}
            {copyPending ? "Copiando…" : copyFailed ? "Reintentar copia" : "Copiar borrador"}
          </button>

          <div className="grid grid-cols-2 gap-2 md:gap-3">
            <button
              type="button"
              onClick={() => review("approved")}
              disabled={!isOwner || reviewPending !== null}
              aria-disabled={!isOwner}
              aria-busy={reviewPending === "approved" || undefined}
              title={isOwner ? undefined : "Solo el owner puede aprobar o descartar"}
              className={`${buttonClasses("accent-soft", "lg")} disabled:opacity-50`}
            >
              {reviewPending === "approved" ? (
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-accent-300/30 border-t-accent-300" aria-hidden="true" />
              ) : (
                <CheckIcon className="h-4 w-4" />
              )}
              Aprobar
            </button>
            <button
              type="button"
              onClick={() => review("rejected")}
              disabled={!isOwner || reviewPending !== null}
              aria-disabled={!isOwner}
              aria-busy={reviewPending === "rejected" || undefined}
              title={isOwner ? undefined : "Solo el owner puede aprobar o descartar"}
              className={`${buttonClasses("danger", "lg")} disabled:opacity-50`}
            >
              {reviewPending === "rejected" ? (
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-danger-300/30 border-t-danger-300" aria-hidden="true" />
              ) : (
                <CloseIcon className="h-4 w-4" />
              )}
              Descartar
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-3 md:mt-4">
          <button
            type="button"
            onClick={copy}
            disabled={copyPending}
            className={`${buttonClasses(draft.status === "rejected" ? "secondary" : "primary", "lg")} w-full`}
          >
            {copyPending ? (
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-accent-on/30 border-t-accent-on" aria-hidden="true" />
            ) : (
              <ClipboardIcon className="h-4 w-4" />
            )}
            {copyPending
              ? "Copiando…"
              : copyFailed
                ? "Reintentar copia"
                : draft.status === "approved"
                  ? "Copiar de nuevo"
                  : "Copiar igualmente"}
          </button>
        </div>
      )}

      <p className="mt-2.5 text-center text-[10px] leading-relaxed text-content-muted md:text-[11px]">
        {draft.status === "pending_review"
          ? isOwner
            ? "La revisión no dispara ningún envío · el borrador y las evidencias se conservan."
            : "Solo el owner puede aprobar o descartar · tú puedes copiar el borrador."
          : "La revisión quedó registrada · no se envía nada · el borrador y las evidencias se conservan."}
      </p>

      <Toast toast={toast} onDismiss={dismiss} />
    </section>
  );
}
