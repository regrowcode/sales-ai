/**
 * Estados empty y error (design/tokens.md §6): icono en anillo punteado,
 * título, explicación y CTA; el error muestra código de dominio y reintento.
 */

import type { ReactNode } from "react";
import { AlertIcon, SearchIcon } from "@/components/icons";
import { CodeChip } from "@/components/ui/status-pill";

export function EmptyState({
  title,
  description,
  icon,
  actions,
  note,
  tone = "default",
}: {
  title: string;
  description: string;
  icon?: ReactNode;
  actions?: ReactNode;
  note?: string;
  tone?: "default" | "danger";
}) {
  return (
    <div className="rounded-2xl border border-dashed border-line-strong bg-surface px-8 py-14 text-center">
      <div
        className={`mx-auto flex h-14 w-14 items-center justify-center rounded-full border border-dashed text-content-muted ${
          tone === "danger" ? "border-danger-400/25 bg-danger-500/10 text-danger-300" : "border-line-strong"
        }`}
      >
        {icon ?? <SearchIcon className="h-6 w-6" />}
      </div>
      <h2 className="mt-4 text-[16px] font-semibold text-content-primary">{title}</h2>
      <p className="mx-auto mt-2 max-w-md text-[13px] leading-relaxed text-content-secondary">{description}</p>
      {actions ? <div className="mt-6 flex flex-wrap items-center justify-center gap-3">{actions}</div> : null}
      {note ? <p className="mt-4 text-[12px] text-content-muted">{note}</p> : null}
    </div>
  );
}

export function ErrorBanner({
  title,
  detail,
  code,
  action,
}: {
  title: string;
  detail: string;
  code?: string;
  action?: ReactNode;
}) {
  return (
    <div
      className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger-400/30 bg-danger-500/10 px-5 py-4"
      role="alert"
    >
      <div className="flex items-start gap-3">
        <AlertIcon className="mt-0.5 h-5 w-5 shrink-0 text-danger-300" />
        <div>
          <p className="text-[14px] font-semibold text-danger-300">{title}</p>
          <p className="mt-0.5 text-[12.5px] text-content-secondary">{detail}</p>
        </div>
      </div>
      <div className="flex items-center gap-3">
        {code ? <CodeChip code={code} /> : null}
        {action}
      </div>
    </div>
  );
}
