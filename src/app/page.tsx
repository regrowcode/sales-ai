/**
 * Portada mínima privada del piloto (fuera del mockup REG-51). No expone
 * datos: enlaza a la puerta de acceso. El smoke de integración (REG-47)
 * verifica esta ruta con 200 + texto estático.
 */

import Link from "next/link";
import { BrandIcon, LockIcon } from "@/components/icons";
import { getHomeContent } from "@/lib/home";

export default function Home() {
  const { title, body } = getHomeContent();
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-6 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-accent-400 to-accent-600 shadow-glow">
        <BrandIcon className="h-6 w-6 text-accent-on" />
      </div>
      <h1 className="mt-4 text-[24px] font-semibold tracking-tight text-content-primary">{title}</h1>
      <p className="mt-2 max-w-md text-[13px] leading-relaxed text-content-secondary">{body}</p>
      <Link
        href="/acceso"
        className="mt-6 inline-flex h-11 items-center gap-2 rounded-lg bg-accent-500 px-5 text-sm font-semibold text-accent-on shadow-glow transition hover:bg-accent-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400"
      >
        <LockIcon className="h-4 w-4" />
        Entrar al panel
      </Link>
      <p className="mt-6 text-[12px] text-content-muted">MVP · piloto privado de prospección</p>
    </main>
  );
}
