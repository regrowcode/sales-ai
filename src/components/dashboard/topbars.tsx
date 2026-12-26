/**
 * Barra superior móvil (mockup 02·b/03·b) y cabecera de detalle móvil
 * (04·b). Server Components; la acción manual es la misma isla de cliente.
 * El cierre de sesión está disponible también en móvil (formulario con
 * Server Action: alcanzable por teclado y con foco visible).
 */

import Link from "next/link";
import type { MemberRole } from "@/lib/domain/types";
import { ArrowLeftIcon, BrandIcon, LogoutIcon } from "@/components/icons";
import { Avatar } from "@/components/ui/widgets";
import { RunSearchButton } from "@/components/dashboard/run-search-button";
import { logout } from "@/lib/dashboard/actions";

const TARGET =
  "inline-flex h-11 w-11 items-center justify-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400";

function MobileLogoutButton() {
  return (
    <form action={logout}>
      <button
        type="submit"
        className={`${TARGET} rounded-lg border border-line bg-elevated text-content-muted transition-colors hover:border-line-strong hover:text-content-secondary`}
        aria-label="Cerrar sesión"
      >
        <LogoutIcon className="h-4 w-4" />
      </button>
    </form>
  );
}

export function MobileDashboardTopbar({
  user,
  campaignId,
  campaignDisabledReason,
}: {
  user: { name: string; role: MemberRole };
  campaignId: string | null;
  campaignDisabledReason: string | null;
}) {
  return (
    <div className="flex h-14 items-center justify-between border-b border-line-subtle bg-surface px-4 md:hidden">
      <div className="flex items-center gap-2.5">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-accent-400 to-accent-600">
          <BrandIcon className="h-4 w-4 text-accent-on" />
        </div>
        <p className="text-[14px] font-semibold text-content-primary">Regrowcode</p>
      </div>
      <div className="flex items-center gap-2">
        <RunSearchButton
          campaignId={campaignId}
          disabledReason={campaignDisabledReason}
          iconOnly
        />
        <MobileLogoutButton />
        <Avatar name={user.name} />
      </div>
    </div>
  );
}

export function MobileDetailTopbar({ title }: { title: string }) {
  return (
    <div className="flex h-14 items-center justify-between gap-2 border-b border-line-subtle bg-surface px-4 md:hidden">
      <div className="flex min-w-0 items-center gap-2.5">
        <Link
          href="/dashboard"
          className={`${TARGET} shrink-0 rounded-lg border border-line bg-elevated text-content-secondary transition-colors hover:border-accent-400/50 hover:text-accent-300`}
          aria-label="Volver a prospectos"
        >
          <ArrowLeftIcon className="h-4 w-4" />
        </Link>
        <p className="truncate text-[13px] font-medium text-content-secondary">{title}</p>
      </div>
      <MobileLogoutButton />
    </div>
  );
}
