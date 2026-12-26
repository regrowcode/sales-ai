"use client";

/**
 * Toast inferior centrado (design/tokens.md §6): bg/elevated + borde fuerte,
 * auto-hide 4 s, anunciado por lectores con aria-live (tokens §10).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { CheckIcon, CloseIcon } from "@/components/icons";

export interface ToastMessage {
  tone: "success" | "error";
  title: string;
  detail?: string;
}

const AUTO_HIDE_MS = 4_000;

export function useToast() {
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dismiss = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    setToast(null);
  }, []);

  const show = useCallback(
    (message: ToastMessage) => {
      if (timer.current !== null) clearTimeout(timer.current);
      setToast(message);
      timer.current = setTimeout(() => {
        timer.current = null;
        setToast(null);
      }, AUTO_HIDE_MS);
    },
    [],
  );

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  return { toast, show, dismiss };
}

export function Toast({
  toast,
  onDismiss,
}: {
  toast: ToastMessage | null;
  onDismiss?: () => void;
}) {
  if (toast === null) return null;
  const success = toast.tone === "success";
  return (
    <div
      className="pointer-events-none fixed bottom-6 left-1/2 z-40 -translate-x-1/2"
      role="status"
      aria-live="polite"
    >
      <div className="pointer-events-auto flex items-center gap-3 rounded-xl border border-line-strong bg-elevated px-4 py-3 shadow-pop">
        <span
          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${
            success
              ? "border-accent-400/25 bg-accent-glow text-accent-300"
              : "border-danger-400/25 bg-danger-500/10 text-danger-300"
          }`}
        >
          {success ? <CheckIcon className="h-3.5 w-3.5" /> : <CloseIcon className="h-3.5 w-3.5" />}
        </span>
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-content-primary">{toast.title}</p>
          {toast.detail ? <p className="text-[11px] text-content-muted">{toast.detail}</p> : null}
        </div>
        {onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-content-muted transition-colors hover:bg-hover hover:text-content-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400 md:h-9 md:w-9"
            aria-label="Cerrar aviso"
          >
            <CloseIcon className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

export type ToastChild = ReactNode;
