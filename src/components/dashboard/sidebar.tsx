/**
 * Sidebar de escritorio (mockup 02·a): navegación, campaña activa con
 * programación diaria apagada y usuario con cierre de sesión. Server Component.
 */

import Link from "next/link";
import type { MemberRole } from "@/lib/domain/types";
import type { CampaignSummary } from "@/lib/dashboard/types";
import { BrandIcon, ClockIcon, LogoutIcon, TargetIcon } from "@/components/icons";
import { Avatar, SchedulerSwitch } from "@/components/ui/widgets";
import { dashboardHref, type DashboardTab } from "@/lib/ui/hrefs";
import { logout } from "@/lib/dashboard/actions";

export function DashboardSidebar({
  user,
  campaign,
  prospectCount,
  activeTab,
}: {
  user: { name: string; role: MemberRole };
  campaign: CampaignSummary | null;
  /** null = desconocido (estado de error): se omite el contador. */
  prospectCount: number | null;
  activeTab: DashboardTab;
}) {
  const prospectsActive = activeTab === "prospectos";
  const runsActive = activeTab === "ejecuciones";
  const roleLabel = user.role === "owner" ? "Owner" : "Miembro";

  return (
    <aside className="hidden w-64 shrink-0 flex-col border-r border-line-subtle bg-surface md:flex">
      <div className="flex h-16 items-center gap-3 border-b border-line-subtle px-5">
        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-accent-400 to-accent-600 shadow-glow">
          <BrandIcon className="h-5 w-5 text-accent-on" />
        </div>
        <div>
          <p className="text-[14px] font-semibold leading-tight text-content-primary">Regrowcode</p>
          <p className="text-[11px] leading-tight text-content-muted">Sales AI</p>
        </div>
      </div>

      <nav className="flex-1 space-y-1 px-3 py-4" aria-label="Secciones del panel">
        {prospectsActive ? (
          <span
            aria-current="page"
            className="flex items-center gap-3 rounded-lg bg-accent-glow px-3 py-2.5 text-sm font-medium text-accent-300 ring-1 ring-inset ring-accent-400/20"
          >
            <TargetIcon className="h-4 w-4" />
            Prospectos
            {prospectCount === null ? null : (
              <span className="ml-auto rounded-full border border-accent-400/25 bg-elevated px-2 py-0.5 text-[11px] font-semibold tabular-nums">
                {prospectCount}
              </span>
            )}
          </span>
        ) : (
          <Link
            href={dashboardHref({ tab: "prospectos" })}
            className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-content-secondary transition-colors hover:bg-hover hover:text-content-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400"
          >
            <TargetIcon className="h-4 w-4" />
            Prospectos
            {prospectCount === null ? null : (
              <span className="ml-auto rounded-full border border-line bg-elevated px-2 py-0.5 text-[11px] font-medium tabular-nums text-content-muted">
                {prospectCount}
              </span>
            )}
          </Link>
        )}
        {runsActive ? (
          <span
            aria-current="page"
            className="flex items-center gap-3 rounded-lg bg-accent-glow px-3 py-2.5 text-sm font-medium text-accent-300 ring-1 ring-inset ring-accent-400/20"
          >
            <ClockIcon className="h-4 w-4" />
            Ejecuciones
          </span>
        ) : (
          <Link
            href={dashboardHref({ tab: "ejecuciones" })}
            className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-content-secondary transition-colors hover:bg-hover hover:text-content-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400"
          >
            <ClockIcon className="h-4 w-4" />
            Ejecuciones
          </Link>
        )}

        <p className="px-3 pb-2 pt-6 text-[11px] font-semibold uppercase tracking-[0.08em] text-content-muted">
          Campaña activa
        </p>
        <div className="rounded-xl border border-line bg-elevated p-4">
          {campaign === null ? (
            <p className="text-[12px] leading-relaxed text-content-muted">
              Sin campaña habilitada. Configúrala con el equipo antes de iniciar búsquedas.
            </p>
          ) : (
            <>
              <p className="text-[13px] font-semibold leading-snug text-content-primary">{campaign.name}</p>
              <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-content-secondary">{campaign.query}</p>
              <div className="mt-3 flex items-center justify-between text-[12px] text-content-muted">
                <span>Máx. {campaign.maxResults} resultados</span>
                <span>{campaign.enabled ? "Manual" : "Apagada"}</span>
              </div>
            </>
          )}
          <div className="mt-3 flex items-center justify-between border-t border-line-subtle pt-3">
            <div>
              <p className="text-[12px] font-medium text-content-secondary">Programación diaria</p>
              <p className="text-[11px] text-content-muted">Apagada por defecto</p>
            </div>
            <SchedulerSwitch />
          </div>
        </div>
      </nav>

      <div className="border-t border-line-subtle p-4">
        <div className="flex items-center gap-3">
          <Avatar name={user.name} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-medium text-content-primary">{user.name}</p>
            <p className="text-[11px] text-content-muted">{roleLabel} · Regrowcode</p>
          </div>
          <form action={logout}>
            <button
              type="submit"
              className="rounded-lg border border-line p-2 text-content-muted transition-colors hover:border-line-strong hover:text-content-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400"
              aria-label="Cerrar sesión"
            >
              <LogoutIcon className="h-4 w-4" />
            </button>
          </form>
        </div>
      </div>
    </aside>
  );
}
