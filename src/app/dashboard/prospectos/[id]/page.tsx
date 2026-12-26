/**
 * /dashboard/prospectos/[id] (mockup 04·a–04·d + estados 06·h/06·i): ficha
 * completa con puntuación explicable, hallazgos con cita y borrador oficial
 * para revisión humana. Server Component: el detalle, el análisis y las
 * fuentes se leen con el contrato del backend; nunca se envía nada.
 */

import type { Metadata } from "next";
import Link from "next/link";
import { AlertIcon, ArrowLeftIcon, InfoIcon, RefreshIcon, SearchIcon } from "@/components/icons";
import { DashboardShell } from "@/components/dashboard/shell";
import { MobileDetailTopbar } from "@/components/dashboard/topbars";
import { DetailBreadcrumb, DetailHeader } from "@/components/dashboard/detail/detail-header";
import { ScoreBreakdown } from "@/components/dashboard/detail/score-breakdown";
import { FindingsList } from "@/components/dashboard/detail/findings-list";
import { EvidencesPanel, FichaPanel } from "@/components/dashboard/detail/ficha-evidences";
import { DraftReviewPanel } from "@/components/dashboard/draft-review";
import { AnalyzeButton } from "@/components/dashboard/analyze-button";
import { CodeChip } from "@/components/ui/status-pill";
import { EmptyState, ErrorBanner } from "@/components/ui/states";
import { DomainError, UnavailableError } from "@/lib/data/errors";
import { getCampaigns, getProspectDetail, requireViewer } from "@/lib/dashboard/server";
import type { ProspectDetailResult } from "@/lib/dashboard/types";
import { describeActionError } from "@/lib/ui/action-errors";

export const metadata: Metadata = {
  title: "Prospecto · Regrowcode Sales AI",
};

export default async function ProspectDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const viewer = await requireViewer();

  // Campañas para la sidebar y el nombre de campaña del prospecto; si fallan
  // no se rompe el detalle (la ficha muestra «—»).
  const campaigns = await getCampaigns(viewer).catch(() => null);
  const activeCampaign = campaigns === null ? null : (campaigns.find((c) => c.enabled) ?? campaigns[0] ?? null);

  let detail: ProspectDetailResult | null = null;
  let failure: DomainError | null = null;
  try {
    detail = await getProspectDetail(viewer, id);
  } catch (error) {
    failure = error instanceof DomainError ? error : new UnavailableError();
  }

  const shell = (children: React.ReactNode, title: string) => (
    <DashboardShell
      viewer={viewer}
      campaign={activeCampaign}
      prospectCount={null}
      activeTab="prospectos"
      mobileBar={<MobileDetailTopbar title={title} />}
    >
      {children}
    </DashboardShell>
  );

  // 06·i · no encontrado o inaccesible (IDOR-safe: mismo estado para ambos).
  if (detail === null && failure !== null && failure.code === "NOT_FOUND") {
    return shell(
      <main className="min-w-0 flex-1">
        <div className="px-4 pt-4 md:px-8 md:pt-6">
          <nav className="flex items-center gap-2 text-[12px] text-content-muted" aria-label="Migas de pan">
            <Link href="/dashboard" className="inline-flex items-center gap-1.5 transition-colors hover:text-content-secondary">
              <ArrowLeftIcon className="h-3.5 w-3.5" />
              Prospectos
            </Link>
            <span className="text-content-secondary">—</span>
          </nav>
        </div>
        <div className="flex min-h-[60vh] items-center justify-center px-4 py-10 md:px-8">
          <div className="w-full max-w-[480px] rounded-2xl border border-dashed border-line-strong bg-surface px-6 py-10 text-center md:px-8 md:py-12">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border border-danger-400/25 bg-danger-500/10 text-danger-300">
              <SearchIcon className="h-6 w-6" />
            </div>
            <h1 className="mt-4 text-[18px] font-semibold text-content-primary">
              Prospecto no encontrado o inaccesible
            </h1>
            <p className="mt-2 text-[13px] leading-relaxed text-content-secondary">
              Puede que el enlace sea incorrecto, que el prospecto se haya descartado o que no pertenezca a tu
              organización.
            </p>
            <div className="mt-4 flex justify-center">
              <CodeChip code="NOT_FOUND" tone="muted" />
            </div>
            <Link
              href="/dashboard"
              className="mt-6 inline-flex h-11 items-center gap-2 rounded-lg bg-accent-500 px-4 text-sm font-semibold text-accent-on shadow-glow transition hover:bg-accent-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400 md:h-10"
            >
              <ArrowLeftIcon className="h-4 w-4" />
              Volver a prospectos
            </Link>
            <p className="mt-4 text-[11.5px] text-content-muted">
              Si esperabas verlo aquí, revisa que la URL venga de la lista del panel.
            </p>
          </div>
        </div>
      </main>,
      "Prospecto no encontrado",
    );
  }

  // Error de datos (patrón 06·c aplicado al detalle).
  if (detail === null) {
    const copy = failure !== null ? describeActionError(failure.code) : describeActionError(null);
    return shell(
      <main className="min-w-0 flex-1 px-4 py-6 md:px-8">
        <ErrorBanner
          title="No se pudo cargar el prospecto"
          detail={copy.detail}
          code={failure !== null && failure.code !== "UNKNOWN" ? failure.code : undefined}
          action={
            <Link
              href={`/dashboard/prospectos/${encodeURIComponent(id)}`}
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-accent-500 px-3.5 text-[13px] font-semibold text-accent-on shadow-glow transition hover:bg-accent-400"
            >
              <RefreshIcon className="h-4 w-4" />
              Reintentar
            </Link>
          }
        />
        <EmptyState
          tone="danger"
          title="El detalle no está disponible ahora"
          description="Puede ser un problema temporal del servicio de datos. Reintenta en unos segundos: las ejecuciones en marcha no se ven afectadas."
          actions={
            <Link
              href="/dashboard"
              className="inline-flex h-11 items-center rounded-lg border border-line-strong bg-elevated px-4 text-sm font-medium text-content-primary transition-colors hover:border-accent-400/50 hover:text-accent-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400 md:h-10"
            >
              Ir a prospectos
            </Link>
          }
        />
      </main>,
      "Error de carga",
    );
  }

  // --- Detalle disponible ----------------------------------------------------
  const { prospect, analysis, officialDraft, evidence } = detail;
  const scored = analysis !== null && analysis.status === "scored";
  // La puntuación mostrada procede SIEMPRE del último análisis oficial
  // (reg50-v1); proyecciones legacy sin análisis se tratan como pendientes.
  const ringScore = scored ? analysis.score : null;
  const analyzed = analysis !== null;
  const campaignName =
    campaigns !== null && prospect.campaignId !== null
      ? (campaigns.find((c) => c.id === prospect.campaignId)?.name ?? null)
      : null;
  const lastEvidenceAt = evidence.items[0]?.observedAt ?? null;
  const findings = analysis?.findings ?? [];
  const facts = findings.filter((f) => f.kind === "fact");
  const hypotheses = findings.filter((f) => f.kind === "hypothesis");

  return shell(
    <main className="min-w-0 flex-1 pb-10 md:pb-14">
      <div className="hidden px-8 pt-6 md:block">
        <DetailBreadcrumb name={prospect.name} />
      </div>

      <div className="px-4 pt-4 md:px-8 md:pt-0">
        <DetailHeader
          prospect={{
            id: prospect.id,
            name: prospect.name,
            normalizedDomain: prospect.normalizedDomain,
            website: prospect.website,
            status: prospect.status,
            createdAt: prospect.createdAt,
          }}
          campaignName={campaignName}
          score={ringScore}
          analyzed={analyzed}
        />
      </div>

      <div className="space-y-4 px-4 py-4 md:space-y-6 md:px-8 md:py-6">
        {/* Aviso de análisis en curso o fallido (estados de la acción) */}
        {analysis !== null && analysis.status === "running" ? (
          <div className="flex items-start gap-3 rounded-xl border border-info-400/25 bg-info-400/10 px-4 py-3" role="status">
            <InfoIcon className="mt-0.5 h-4 w-4 shrink-0 text-info-300" />
            <p className="text-[13px] leading-relaxed text-content-secondary">
              El análisis está en curso. La puntuación y los hallazgos aparecerán al terminar; esta página se
              actualiza al reanalizar o recargar.
            </p>
          </div>
        ) : null}
        {analysis !== null && analysis.status === "failed" ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger-400/30 bg-danger-500/10 px-4 py-3" role="alert">
            <div className="flex items-start gap-3">
              <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-danger-300" />
              <div>
                <p className="text-[13px] font-semibold text-danger-300">El último análisis falló</p>
                <p className="mt-0.5 text-[12px] leading-relaxed text-content-secondary">
                  No se escribió puntuación ni borrador. Lanza un análisis nuevo con «Volver a analizar».
                </p>
              </div>
            </div>
            {analysis.errorCode !== null ? <CodeChip code={analysis.errorCode} /> : null}
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3 md:gap-6">
          <div className="space-y-4 md:col-span-2 md:space-y-6">
            <ScoreBreakdown
              scoreReasons={scored ? analysis.scoreReasons : []}
              score={ringScore}
              scoreVersion={analysis?.scoreVersion ?? "reg50-v1"}
            />
            <FindingsList
              findings={findings}
              evidences={evidence.items}
              emptyAction={
                !analyzed ? (
                  <AnalyzeButton
                    prospectId={prospect.id}
                    prospectName={prospect.name}
                    analyzable
                  />
                ) : null
              }
            />
            <p className="hidden text-[12px] leading-relaxed text-content-muted md:block">
              {facts.length} hecho{facts.length === 1 ? "" : "s"} · {hypotheses.length} hipótesis con cita ·{" "}
              {evidence.total} fuente{evidence.total === 1 ? "" : "s"} guardadas.
            </p>
          </div>

          <div className="space-y-4 md:space-y-6">
            <FichaPanel
              prospect={{
                id: prospect.id,
                normalizedDomain: prospect.normalizedDomain,
                website: prospect.website,
                status: prospect.status,
                createdAt: prospect.createdAt,
              }}
              campaignName={campaignName}
              lastEvidenceAt={lastEvidenceAt}
            />
            <EvidencesPanel evidences={evidence.items} />
          </div>
        </div>

        {/* Borrador oficial: copia manual y revisión owner-only (04·a / 05·a–d) */}
        {officialDraft !== null ? (
          <DraftReviewPanel
            draft={{
              id: officialDraft.draftId,
              status: officialDraft.status,
              body: officialDraft.body,
              createdAt: officialDraft.createdAt,
              updatedAt: officialDraft.updatedAt,
            }}
            evidenceCount={officialDraft.evidenceIds.length}
            isOwner={viewer.role === "owner"}
          />
        ) : (
          <div className="rounded-2xl border border-dashed border-line-strong bg-surface px-6 py-10 text-center md:px-8 md:py-12">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-dashed border-line-strong text-content-muted">
              <InfoIcon className="h-5 w-5" />
            </div>
            <p className="mt-3 text-[13px] font-semibold text-content-primary">Sin borrador</p>
            <p className="mt-1.5 text-[12px] leading-relaxed text-content-muted">
              {ringScore === null
                ? "El borrador se genera solo tras un análisis con puntuación y evidencia suficientes."
                : `${ringScore}/100 está por debajo del umbral (70). El borrador se genera solo con puntuación y evidencia suficientes.`}
            </p>
          </div>
        )}
      </div>
    </main>,
    prospect.name,
  );
}
