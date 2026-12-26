/**
 * /acceso (mockup 01·a–01·d): puerta única del panel. Server Component: si ya
 * hay sesión válida redirige a /dashboard; si no, muestra el formulario.
 * Sin registro público, sin acceso anónimo. Datos 100 % ficticios en los
 * fixtures; cero consumo externo.
 */

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BrandIcon, LockIcon } from "@/components/icons";
import { LoginForm } from "@/components/dashboard/login-form";
import { getViewer } from "@/lib/dashboard/server";

export const metadata: Metadata = {
  title: "Acceso · Regrowcode Sales AI",
};

export default async function AccesoPage() {
  const viewer = await getViewer();
  if (viewer !== null) redirect("/dashboard");

  return (
    <main className="relative flex min-h-dvh flex-col items-center justify-center overflow-hidden px-4 py-10 md:px-6">
      {/* Halo y trama del mockup (decorativos, sin contenido) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{ background: "radial-gradient(900px 480px at 50% -8%, rgba(52,211,153,0.10), transparent 62%)" }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-30"
        style={{
          backgroundImage: "radial-gradient(rgba(255,255,255,0.05) 1px, transparent 1px)",
          backgroundSize: "28px 28px",
        }}
      />

      <div className="relative w-full max-w-[420px]">
        <div className="mb-7 flex flex-col items-center text-center md:mb-8">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-accent-400 to-accent-600 shadow-glow md:h-12 md:w-12">
            <BrandIcon className="h-5 w-5 text-accent-on md:h-6 md:w-6" />
          </div>
          <p className="mt-3 text-[16px] font-semibold tracking-tight text-content-primary md:mt-4 md:text-[17px]">
            Regrowcode Sales AI
          </p>
          <p className="mt-1 hidden text-[13px] text-content-muted md:block">
            Prospección con evidencia verificable
          </p>
        </div>

        <div className="rounded-2xl border border-line bg-surface/95 p-6 shadow-pop md:p-8">
          <div className="mb-6 hidden md:block">
            <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-accent-400/25 bg-accent-glow px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-accent-300">
              <LockIcon className="h-3.5 w-3.5" />
              Acceso privado
            </div>
            <h1 className="text-[24px] font-semibold leading-tight tracking-tight text-content-primary">
              Entra a tu panel de ventas
            </h1>
            <p className="mt-2 text-[13px] leading-relaxed text-content-secondary">
              Solo miembros de la organización Regrowcode. Sin registro público ni acceso anónimo.
            </p>
          </div>

          <div className="mb-4 md:hidden">
            <div className="inline-flex items-center gap-2 rounded-full border border-accent-400/25 bg-accent-glow px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-accent-300">
              <LockIcon className="h-3.5 w-3.5" />
              Acceso privado
            </div>
            <h1 className="mt-3 text-[20px] font-semibold leading-tight tracking-tight text-content-primary">
              Entra a tu panel de ventas
            </h1>
          </div>

          <LoginForm />
        </div>

        <p className="mt-6 text-center text-[12px] text-content-muted">MVP · piloto privado de prospección</p>
      </div>
    </main>
  );
}
