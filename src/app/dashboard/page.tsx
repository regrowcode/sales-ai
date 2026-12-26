/**
 * /dashboard (mockup 02/03 + estados 06·a–06·g): pestañas Prospectos y
 * Ejecuciones. Server Component: resuelve el viewer UNA vez (requireViewer)
 * y hace las lecturas del contrato en paralelo; el filtrado (estado,
 * ejecuciones y búsqueda) y la paginación viajan en searchParams (100 %
 * servidor). Datos de fixtures: cero consumo externo; la programación diaria
 * permanece apagada.
 *
 * Orden móvil (mockup 02·b/03·b): segmentado → búsqueda → 2 KPIs → chips →
 * tarjetas. Una página fuera de rango devuelve lista vacía con el total real
 * (contrato BE): se ofrece navegación recuperable a la primera página.
 */

import type { Metadata } from "next";
import Link from "next/link";
import { RefreshIcon } from "@/components/icons";
import { DashboardSearchForm, ProspectFilterChips } from "@/components/dashboard/filters";
import { ProspectsTable, ProspectCardList } from "@/components/dashboard/prospects";
import { DashboardShell } from "@/components/dashboard/shell";
import { MobileDashboardTopbar } from "@/components/dashboard/topbars";
import { RunSearchButton } from "@/components/dashboard/run-search-button";
import { RunCardList, RunsTable } from "@/components/dashboard/runs";
import { EmptyState, ErrorBanner } from "@/components/ui/states";
import { KpiCard, Pagination, SegmentedTabs } from "@/components/ui/widgets";
import { DomainError } from "@/lib/data/errors";
import {
  getCampaigns,
  getDashboardSummary,
  getProspectList,
  getRunList,
  requireViewer,
} from "@/lib/dashboard/server";
import type {
  CampaignSummary,
  DashboardSummary,
  PageInfo,
  ProspectListItem,
  RunItem,
} from "@/lib/dashboard/types";
import { describeActionError } from "@/lib/ui/action-errors";
import { formatEuros } from "@/lib/ui/format";
import {
  RUN_FILTERS,
  RUN_FILTER_LABELS,
  dashboardHref,
  parseDashboardParams,
  runsTotalKpiLabel,
  type RunFilter,
} from "@/lib/ui/hrefs";
import { DRAFT_THRESHOLD } from "@/lib/ui/status";

export const metadata: Metadata = {
  title: "Dashboard · Regrowcode Sales AI",
};

/** Map "todos" (URL del UI) → "all" (filtro del contrato). */
function statusFilter(estado: string): string {
  return estado === "todos" ? "all" : estado;
}

/** Map "completadas"/"errores" (URL del UI) → filtro de runs del contrato. */
function runStatusFilter(runFilter: RunFilter): string {
  return runFilter === "todas" ? "all" : runFilter === "completadas" ? "completed" : "failed";
}

interface DashboardData {
  summary: DashboardSummary;
  campaigns: CampaignSummary[];
  prospects: { items: ProspectListItem[]; pageInfo: PageInfo };
  runs: { items: RunItem[]; pageInfo: PageInfo };
}

/** Enlace de recuperación cuando la página pedida no tiene filas. */
function OutOfRangeActions({ params }: { params: { tab: "prospectos" | "ejecuciones" } }) {
  return (
    <Link
      href={dashboardHref({ tab: params.tab })}
      className="inline-flex h-11 items-center gap-2 rounded-lg bg-accent-500 px-4 text-sm font-semibold text-accent-on shadow-glow transition hover:bg-accent-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400 md:h-10"
    >
      Volver a la primera página
    </Link>
  );
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = parseDashboardParams(await searchParams);
  const viewer = await requireViewer();

  let data: DashboardData | null = null;
  let failure: DomainError | null = null;
  try {
    const [summary, campaigns, prospects, runs] = await Promise.all([
      getDashboardSummary(viewer),
      getCampaigns(viewer),
      getProspectList(viewer, {
        page: params.tab === "prospectos" ? params.page : 1,
        status: statusFilter(params.estado),
        search: params.q.length > 0 ? params.q : undefined,
      }),
      getRunList(viewer, {
        page: params.tab === "ejecuciones" ? params.page : 1,
        status: runStatusFilter(params.runFilter),
      }),
    ]);
    data = { summary, campaigns, prospects, runs };
  } catch (error) {
    failure = error instanceof DomainError ? error : null;
  }

  const activeCampaign: CampaignSummary | null =
    data === null
      ? null
      : (data.campaigns.find((campaign) => campaign.enabled) ?? data.campaigns[0] ?? null);
  const runCampaignId = activeCampaign !== null && activeCampaign.enabled ? activeCampaign.id : null;
  const runDisabledReason =
    runCampaignId === null ? "Sin campaña activa habilitada" : null;
  const currentHref = dashboardHref({
    tab: params.tab,
    page: params.page,
    estado: params.estado,
    runFilter: params.runFilter,
    q: params.q,
  });

  const shell = (children: React.ReactNode) => (
    <DashboardShell
      viewer={viewer}
      campaign={activeCampaign}
      prospectCount={data === null ? null : data.summary.totalProspects}
      activeTab={params.tab}
      mobileBar={
        <MobileDashboardTopbar
          user={{ name: viewer.summary.name ?? "Miembro", role: viewer.role }}
          campaignId={runCampaignId}
          campaignDisabledReason={runDisabledReason}
        />
      }
    >
      {children}
    </DashboardShell>
  );

  if (data === null) {
    const copy = failure !== null ? describeActionError(failure.code) : describeActionError(null);
    return shell(
      <main className="min-w-0 flex-1 px-4 py-6 md:px-8 md:py-6">
        <div className="flex items-center justify-between border-b border-line-subtle pb-5 md:px-0">
          <h1 className="text-[22px] font-semibold tracking-tight text-content-primary">
            {params.tab === "ejecuciones" ? "Ejecuciones" : "Prospectos"}
          </h1>
        </div>
        <div className="mt-6">
          <ErrorBanner
            title={copy.title}
            detail={copy.detail}
            code={failure !== null && failure.code !== "UNKNOWN" ? failure.code : undefined}
            action={
              <Link
                href={currentHref}
                className="inline-flex h-11 items-center gap-2 rounded-lg bg-accent-500 px-3.5 text-[13px] font-semibold text-accent-on shadow-glow transition hover:bg-accent-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400 md:h-9"
              >
                <RefreshIcon className="h-4 w-4" />
                Reintentar
              </Link>
            }
          />
          <EmptyState
            tone="danger"
            title="La lista no está disponible ahora"
            description="Puede ser un problema temporal del servicio de datos. Reintenta en unos segundos: las ejecuciones en marcha no se ven afectadas."
            actions={
              <Link
                href={currentHref}
                className="inline-flex h-11 items-center gap-2 rounded-lg bg-accent-500 px-4 text-sm font-semibold text-accent-on shadow-glow transition hover:bg-accent-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400 md:h-10"
              >
                <RefreshIcon className="h-4 w-4" />
                Reintentar
              </Link>
            }
          />
        </div>
      </main>
    );
  }

  const { summary, prospects, runs } = data;
  const prospectsActive = params.tab === "prospectos";
  /** Página solicitada sin filas pero con total real: fuera de rango. */
  const prospectsOutOfRange = prospectsActive && prospects.items.length === 0 && prospects.pageInfo.total > 0;
  const runsOutOfRange = !prospectsActive && runs.items.length === 0 && runs.pageInfo.total > 0;

  /**
   * Fila de KPIs: 2 en móvil (mockup 02·b/03·b) y 4 en escritorio (02·a/03·a).
   * Los dos primeros son los relevantes de cada pestaña; el resto se oculta
   * solo en móvil.
   */
  const kpiRow = (cards: React.ReactNode[]) => (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-4">
      {cards.slice(0, 2)}
      {cards.slice(2, 4).map((card, index) => (
        <div key={index} className="hidden md:block">
          {card}
        </div>
      ))}
    </div>
  );

  const prospectsKpis = [
    <KpiCard
      key="total"
      eyebrow="Prospectos totales"
      value={summary.totalProspects}
      note="Deduplicados por dominio canónico"
    />,
    <KpiCard
      key="drafts"
      eyebrow="Borradores por revisar"
      value={summary.pendingDrafts}
      note={`Generados al superar ${DRAFT_THRESHOLD}/100`}
    />,
    <KpiCard
      key="avg"
      eyebrow="Puntuación media"
      value={
        summary.averageScore === null ? (
          <span className="text-content-muted">—</span>
        ) : (
          <>
            {summary.averageScore}
            <span className="text-[15px] font-medium text-content-muted">/100</span>
          </>
        )
      }
      note={
        summary.scoredWindow === 0
          ? "Sin prospectos puntuados"
          : `Media de los últimos ${summary.scoredWindow} puntuados`
      }
    />,
    <KpiCard
      key="cost"
      eyebrow="Coste estimado hoy"
      value={formatEuros(summary.estimatedCostToday)}
      note="Ejecuciones creadas hoy (UTC)"
    />,
  ];

  const runsKpis = [
    <KpiCard
      key="runs"
      eyebrow={runsTotalKpiLabel(params.runFilter)}
      value={runs.pageInfo.total}
      note="Una sola ejecución activa global"
    />,
    <KpiCard
      key="cost"
      eyebrow="Coste estimado hoy"
      value={formatEuros(summary.estimatedCostToday)}
      note="Ejecuciones creadas hoy (UTC)"
    />,
    <KpiCard
      key="found"
      eyebrow="Resultados de la página"
      value={runs.items.reduce((sum, run) => sum + (run.totalFound ?? 0), 0)}
      note="Encontrados en las ejecuciones listadas"
    />,
    <KpiCard
      key="drafts"
      eyebrow="Borradores por revisar"
      value={summary.pendingDrafts}
      note={`Generados al superar ${DRAFT_THRESHOLD}/100`}
    />,
  ];

  if (prospectsActive) {
    return shell(
      <main className="min-w-0 flex-1">
        {/* Cabecera de escritorio (02·a) */}
        <div className="hidden items-center justify-between gap-3 border-b border-line-subtle px-8 py-5 md:flex">
          <div>
            <h1 className="text-[22px] font-semibold tracking-tight text-content-primary">Prospectos</h1>
            <p className="mt-1 text-[13px] text-content-secondary">
              Oportunidades con evidencia verificable, ordenadas por interés
            </p>
          </div>
          <div className="flex items-center gap-3">
            <DashboardSearchForm params={params} id="dashboard-q-desktop" />
            <div className="hidden shrink-0 md:block">
              <RunSearchButton campaignId={runCampaignId} disabledReason={runDisabledReason} />
            </div>
          </div>
        </div>

        {/* Móvil: segmentado → búsqueda (orden del mockup 02·b) */}
        <div className="space-y-3 px-4 pt-4 md:hidden">
          <SegmentedTabs
            items={[
              {
                label: `Prospectos · ${prospects.pageInfo.total}`,
                href: dashboardHref({ tab: "prospectos" }),
                active: true,
              },
              {
                label: "Ejecuciones",
                href: dashboardHref({ tab: "ejecuciones" }),
                active: false,
              },
            ]}
          />
          <DashboardSearchForm params={params} id="dashboard-q-mobile" />
        </div>

        <div className="px-4 py-4 md:px-8 md:py-6">
          {kpiRow(prospectsKpis)}

          {/* Filtros + orden (02·a): el orden por puntuación es el real del contrato. */}
          <div className="mb-4 mt-4 flex flex-wrap items-center justify-between gap-3 md:mt-6">
            <ProspectFilterChips params={params} />
            <span className="hidden items-center gap-2 md:inline-flex">
              <span className="text-[12px] text-content-muted">Orden</span>
              <span className="inline-flex h-8 items-center gap-2 rounded-lg border border-line bg-elevated px-3 text-[12px] font-medium text-content-secondary">
                Mayor puntuación
              </span>
            </span>
          </div>

          {prospectsOutOfRange ? (
            <EmptyState
              title="Página fuera de rango"
              description={`La página ${prospects.pageInfo.page} no tiene prospectos: hay ${prospects.pageInfo.total} en total. Vuelve a una página con resultados.`}
              actions={<OutOfRangeActions params={{ tab: "prospectos" }} />}
            />
          ) : prospects.pageInfo.total === 0 ? (
            <EmptyState
              title="Aún no hay prospectos"
              description={
                params.estado !== "todos" || params.q.length > 0
                  ? "Ningún prospecto coincide con el filtro o la búsqueda actual."
                  : "Inicia tu primera búsqueda para detectar agencias con señales verificables. Los resultados llegarán aquí con su puntuación, evidencias y borrador cuando superen el umbral."
              }
              actions={
                <>
                  <RunSearchButton
                    campaignId={runCampaignId}
                    disabledReason={runDisabledReason}
                    label="Iniciar búsqueda"
                  />
                  {params.estado !== "todos" || params.q.length > 0 ? (
                    <Link
                      href={dashboardHref({ tab: "prospectos" })}
                      className="inline-flex h-11 items-center rounded-lg border border-line-strong bg-elevated px-4 text-sm font-medium text-content-primary transition-colors hover:border-accent-400/50 hover:text-accent-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400 md:h-10"
                    >
                      Quitar filtros
                    </Link>
                  ) : (
                    <Link
                      href={dashboardHref({ tab: "ejecuciones" })}
                      className="inline-flex h-11 items-center rounded-lg border border-line-strong bg-elevated px-4 text-sm font-medium text-content-primary transition-colors hover:border-accent-400/50 hover:text-accent-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400 md:h-10"
                    >
                      Ver ejecuciones
                    </Link>
                  )}
                </>
              }
              note="Cada ejecución respeta la cuota diaria global; con los fixtures de REG-49 el coste externo real es cero."
            />
          ) : (
            <>
              <div className="hidden md:block">
                <ProspectsTable rows={prospects.items} />
              </div>
              <div className="md:hidden">
                <ProspectCardList rows={prospects.items} />
              </div>
              <div className="mt-4 overflow-hidden rounded-2xl border border-line bg-surface">
                <Pagination
                  page={prospects.pageInfo.page}
                  pageSize={prospects.pageInfo.pageSize}
                  total={prospects.pageInfo.total}
                  hrefForPage={(page) =>
                    dashboardHref({ tab: "prospectos", page, estado: params.estado, q: params.q })
                  }
                />
              </div>
            </>
          )}
        </div>
      </main>
    );
  }

  // --- Pestaña Ejecuciones (03·a / 03·b) -------------------------------------
  return shell(
    <main className="min-w-0 flex-1">
      <div className="hidden items-center justify-between gap-3 border-b border-line-subtle px-8 py-5 md:flex">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight text-content-primary">Ejecuciones</h1>
          <p className="mt-1 text-[13px] text-content-secondary">
            Historial de búsquedas y análisis de la campaña activa
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2.5 rounded-lg border border-line bg-elevated px-3.5 py-2">
            <span className="h-1.5 w-1.5 rounded-full bg-content-muted" aria-hidden="true" />
            <span className="text-[13px] text-content-secondary">Programación diaria apagada</span>
          </div>
          <div className="hidden shrink-0 md:block">
            <RunSearchButton campaignId={runCampaignId} disabledReason={runDisabledReason} />
          </div>
        </div>
      </div>

      {/* Móvil: segmentado → programación apagada (orden del mockup 03·b) */}
      <div className="space-y-3 px-4 pt-4 md:hidden">
        <SegmentedTabs
          items={[
            {
              label: `Prospectos · ${summary.totalProspects}`,
              href: dashboardHref({ tab: "prospectos" }),
              active: false,
            },
            { label: "Ejecuciones", href: dashboardHref({ tab: "ejecuciones" }), active: true },
          ]}
        />
        <div className="flex items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3.5 py-2.5">
          <span className="text-[12px] text-content-secondary">Programación diaria apagada</span>
          <span className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-line-strong bg-inset" aria-hidden="true">
            <span className="ml-0.5 h-4 w-4 rounded-full bg-[#4A5652]" />
          </span>
        </div>
      </div>

      <div className="px-4 py-4 md:px-8 md:py-6">
        {kpiRow(runsKpis)}

        {/* Filtros reales de ejecuciones (contrato: all | completed | failed). */}
        <div className="mb-4 mt-4 flex flex-wrap items-center justify-between gap-3 md:mt-6">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filtrar ejecuciones por estado">
            {RUN_FILTERS.map((filter) => {
              const active = params.runFilter === filter;
              const label = RUN_FILTER_LABELS[filter];
              return active ? (
                <span
                  key={filter}
                  aria-current="true"
                  className="inline-flex h-11 items-center rounded-lg border border-accent-400/25 bg-accent-glow px-3 text-[12px] font-medium text-accent-300 md:h-8"
                >
                  {label}
                </span>
              ) : (
                <Link
                  key={filter}
                  href={dashboardHref({ tab: "ejecuciones", runFilter: filter })}
                  className="inline-flex h-11 items-center rounded-lg border border-line bg-elevated px-3 text-[12px] font-medium text-content-secondary transition-colors hover:border-line-strong hover:text-content-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400 md:h-8"
                >
                  {label}
                </Link>
              );
            })}
          </div>
          <span className="hidden items-center gap-2 md:inline-flex">
            <span className="text-[12px] text-content-muted">Orden</span>
            <span className="inline-flex h-8 items-center gap-2 rounded-lg border border-line bg-elevated px-3 text-[12px] font-medium text-content-secondary">
              Más recientes
            </span>
          </span>
        </div>

        {runsOutOfRange ? (
          <EmptyState
            title="Página fuera de rango"
            description={`La página ${runs.pageInfo.page} no tiene ejecuciones: hay ${runs.pageInfo.total} en total. Vuelve a una página con resultados.`}
            actions={<OutOfRangeActions params={{ tab: "ejecuciones" }} />}
          />
        ) : runs.pageInfo.total === 0 ? (
          params.runFilter === "todas" ? (
            <EmptyState
              title="Sin ejecuciones todavía"
              description="Cuando lances la primera búsqueda, aquí verás su estado, resultados, coste estimado y cualquier error con su código."
              actions={
                <RunSearchButton
                  campaignId={runCampaignId}
                  disabledReason={runDisabledReason}
                  label="Iniciar búsqueda"
                />
              }
              note="La programación diaria está apagada por defecto"
            />
          ) : (
            <EmptyState
              title="Ninguna ejecución coincide con el filtro"
              description={`No hay ejecuciones ${params.runFilter === "completadas" ? "completadas" : "con errores"} todavía.`}
              actions={
                <Link
                  href={dashboardHref({ tab: "ejecuciones" })}
                  className="inline-flex h-11 items-center rounded-lg border border-line-strong bg-elevated px-4 text-sm font-medium text-content-primary transition-colors hover:border-accent-400/50 hover:text-accent-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400 md:h-10"
                >
                  Ver todas
                </Link>
              }
            />
          )
        ) : (
          <>
            <div className="hidden md:block">
              <RunsTable rows={runs.items} />
            </div>
            <div className="md:hidden">
              <RunCardList rows={runs.items} />
            </div>
            <div className="mt-4 overflow-hidden rounded-2xl border border-line bg-surface">
              <Pagination
                page={runs.pageInfo.page}
                pageSize={runs.pageInfo.pageSize}
                total={runs.pageInfo.total}
                hrefForPage={(page) => dashboardHref({ tab: "ejecuciones", page, runFilter: params.runFilter })}
              />
            </div>
          </>
        )}
      </div>
    </main>
  );
}
