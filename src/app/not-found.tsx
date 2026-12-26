import Link from "next/link";
import { SearchIcon } from "@/components/icons";

export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-6 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-full border border-dashed border-line-strong text-content-muted">
        <SearchIcon className="h-6 w-6" />
      </div>
      <h1 className="mt-4 text-[18px] font-semibold text-content-primary">404 — Página no encontrada</h1>
      <p className="mt-2 max-w-md text-[13px] leading-relaxed text-content-secondary">
        La ruta solicitada no existe en este panel privado.
      </p>
      <Link
        href="/"
        className="mt-6 inline-flex h-10 items-center rounded-lg border border-line-strong bg-elevated px-4 text-sm font-medium text-content-primary transition-colors hover:border-accent-400/50 hover:text-accent-300"
      >
        Volver al inicio
      </Link>
    </main>
  );
}
