/**
 * Historial de ejecuciones (mockup 03·a escritorio / 03·b móvil): estados con
 * pulso en curso, contadores, coste estimado y código de error cuando aplica.
 * Server Components sobre `RunItem` del contrato real.
 */

import { CodeChip, RunStatusPill } from "@/components/ui/status-pill";
import { formatDuration, formatEuros, formatStamp, shortId } from "@/lib/ui/format";
import { runErrorDetail } from "@/lib/ui/run-errors";
import type { RunItem, RunStatus } from "@/lib/dashboard/types";

function resultsLabel(run: RunItem): string {
  if (run.totalFound === null) {
    return run.status === "running" ? "—" : "0 encontrados";
  }
  if (run.totalFound === 0) return "0 encontrados";
  const scored = run.totalScored === null ? "" : ` · ${run.totalScored} puntuados`;
  return `${run.totalFound} encontrados${scored}`;
}

function codeTone(status: RunStatus): "warn" | "danger" | "muted" {
  if (status === "failed") return "danger";
  if (status === "partial") return "warn";
  return "muted";
}

export function RunsTable({
  rows,
  now = new Date().toISOString(),
}: {
  rows: readonly RunItem[];
  now?: string;
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-surface">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-line bg-elevated/60">
            <th scope="col" className="px-5 py-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-content-muted">
              Ejecución
            </th>
            <th scope="col" className="px-5 py-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-content-muted">
              Estado
            </th>
            <th scope="col" className="px-5 py-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-content-muted">
              Resultados
            </th>
            <th scope="col" className="px-5 py-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-content-muted">
              Coste estimado
            </th>
            <th scope="col" className="px-5 py-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-content-muted">
              Iniciada
            </th>
            <th scope="col" className="px-5 py-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-content-muted">
              Finalizada
            </th>
            <th scope="col" className="px-5 py-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-content-muted">
              Código
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((run) => (
            <tr
              key={run.id}
              className={`border-b border-line-subtle transition-colors last:border-b-0 hover:bg-hover/50 ${
                run.status === "running" ? "bg-info-400/[0.04]" : ""
              }`}
            >
              <td className="px-5 py-4">
                <p className="font-mono text-[13px] font-medium text-content-primary">{shortId(run.id)}</p>
                <p className="mt-0.5 truncate text-[12px] text-content-muted">{run.campaignName ?? "—"}</p>
              </td>
              <td className="px-5 py-4">
                <RunStatusPill status={run.status} />
              </td>
              <td className="px-5 py-4 text-[13px] tabular-nums text-content-secondary">
                {resultsLabel(run)}
                {run.status === "running" ? <span className="text-content-muted"> · analizando…</span> : null}
              </td>
              <td className="px-5 py-4 text-[13px] tabular-nums text-content-secondary">
                {run.costEstimate === null ? <span className="text-content-muted">—</span> : formatEuros(run.costEstimate)}
              </td>
              <td className="px-5 py-4 text-[13px] text-content-secondary">
                {run.startedAt === null ? <span className="text-content-muted">—</span> : formatStamp(run.startedAt, now)}
              </td>
              <td className="px-5 py-4 text-[13px] text-content-secondary">
                {run.finishedAt === null || run.startedAt === null ? (
                  <span className="text-content-muted">—</span>
                ) : (
                  <>
                    {formatStamp(run.finishedAt, now)} · {formatDuration(run.startedAt, run.finishedAt)}
                  </>
                )}
              </td>
              <td className="px-5 py-4">
                {run.errorCode === null ? (
                  <span className="text-[13px] text-content-muted">—</span>
                ) : (
                  <span title={runErrorDetail(run.errorCode)}>
                    <CodeChip code={run.errorCode} tone={codeTone(run.status)} />
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RunCardList({
  rows,
  now = new Date().toISOString(),
}: {
  rows: readonly RunItem[];
  now?: string;
}) {
  return (
    <div className="space-y-3">
      {rows.map((run) => (
        <div
          key={run.id}
          className={`rounded-xl border bg-surface p-4 ${
            run.status === "running"
              ? "border-info-400/20 bg-info-400/[0.04]"
              : run.status === "partial"
                ? "border-warn-400/20"
                : run.status === "failed"
                  ? "border-danger-400/20"
                  : "border-line"
          }`}
        >
          <div className="flex items-center justify-between gap-3">
            <p className="truncate font-mono text-[13px] font-medium text-content-primary">{shortId(run.id)}</p>
            <RunStatusPill status={run.status} />
          </div>
          <div className="mt-2.5 flex items-center justify-between gap-3 text-[12px] text-content-secondary">
            <span className="tabular-nums">
              {run.status === "queued" ? (
                <span className="text-content-muted">Esperando la ejecución activa</span>
              ) : (
                resultsLabel(run)
              )}
            </span>
            <span className="shrink-0 text-content-muted">
              {run.startedAt === null ? "—" : formatStamp(run.startedAt, now)}
              {run.finishedAt !== null && run.startedAt !== null
                ? ` · ${formatDuration(run.startedAt, run.finishedAt)}`
                : ""}
            </span>
          </div>
          {run.status === "running" && run.totalFound !== null && run.totalFound > 0 ? (
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-inset">
              <div className="h-full w-[55%] rounded-full bg-info-400/70" />
            </div>
          ) : null}
          {run.errorCode !== null ? (
            <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-line-subtle pt-2.5">
              <CodeChip code={run.errorCode} tone={codeTone(run.status)} />
              <span className="text-[11px] text-content-muted">{runErrorDetail(run.errorCode)}</span>
            </div>
          ) : run.costEstimate !== null ? (
            <div className="mt-2.5 flex items-center justify-between border-t border-line-subtle pt-2.5 text-[12px]">
              <span className="tabular-nums text-content-secondary">{formatEuros(run.costEstimate)}</span>
              <span className="text-content-muted">
                {run.finishedAt === null ? "—" : formatStamp(run.finishedAt, now)}
              </span>
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
