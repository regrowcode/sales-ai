/**
 * Shell privado del dashboard (mockup 02·a): sidebar fija en escritorio,
 * barra superior móvil (una por página: panel o detalle) y contenido fluido.
 * Server Component; la sesión se resuelve UNA vez en cada página
 * (requireViewer) y se pasa como dato.
 */

import type { ReactNode } from "react";
import type { CampaignSummary } from "@/lib/dashboard/types";
import type { Viewer } from "@/lib/dashboard/server";
import { DashboardSidebar } from "@/components/dashboard/sidebar";
import type { DashboardTab } from "@/lib/ui/hrefs";

export function DashboardShell({
  viewer,
  campaign,
  prospectCount,
  activeTab,
  mobileBar,
  children,
}: {
  viewer: Viewer;
  campaign: CampaignSummary | null;
  /** null = desconocido (estado de error): no se inventa el total. */
  prospectCount: number | null;
  activeTab: DashboardTab;
  /** Barra superior móvil de la página actual (botonera o detalle). */
  mobileBar?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh bg-base">
      <DashboardSidebar
        user={{ name: viewer.summary.name ?? viewer.summary.email ?? "Miembro", role: viewer.role }}
        campaign={campaign}
        prospectCount={prospectCount}
        activeTab={activeTab}
      />
      <div className="min-w-0 flex-1">
        {mobileBar}
        {children}
      </div>
    </div>
  );
}
