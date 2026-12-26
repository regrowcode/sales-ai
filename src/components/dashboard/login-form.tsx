"use client";

/**
 * Formulario de acceso (mockup 01·a–01·d): estado default, error de
 * credenciales (mensaje GENÉRICO, sin revelar si el correo existe) y
 * verificación en curso. Sin registro público: solo miembros.
 */

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { EyeIcon, LockIcon, ArrowRightIcon, AlertIcon, SpinnerIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { LOGIN_ERROR, LOGIN_FIELD_ERROR, LOGIN_RATE_LIMITED } from "@/lib/ui/action-errors";
import { login } from "@/lib/dashboard/actions";

export function LoginForm() {
  const router = useRouter();
  const emailId = useId();
  const passwordId = useId();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState(false);
  const [rateLimited, setRateLimited] = useState(false);
  const [pending, startTransition] = useTransition();

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setError(false);
    startTransition(async () => {
      const result = await login({ email: email.trim(), password });
      if (result.ok) {
        router.replace(result.data.redirectTo);
        router.refresh();
        return;
      }
      if (result.code === "RATE_LIMITED") {
        // Limitador de intentos del servidor (ventana fija por IP+correo).
        setError(true);
        setRateLimited(true);
        return;
      }
      // Error genérico (REG-48): nunca distinguir correo inexistente de
      // contraseña errónea ni mostrar texto del servidor.
      setError(true);
      setRateLimited(false);
    });
  }

  const invalid = error ? " border-danger-400/40 ring-2 ring-danger-400/15" : "";

  return (
    <form className="space-y-5" onSubmit={submit} noValidate>
      {error ? (
        <div className="mb-5 rounded-lg border border-danger-400/30 bg-danger-500/10 px-4 py-3" role="alert">
          <div className="flex items-start gap-3">
            <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-danger-300" />
            <div>
              <p className="text-[13px] font-semibold text-danger-300">
                {rateLimited ? LOGIN_RATE_LIMITED.title : LOGIN_ERROR.title}
              </p>
              <p className="mt-0.5 text-[12px] leading-relaxed text-content-secondary">
                {rateLimited ? LOGIN_RATE_LIMITED.detail : LOGIN_ERROR.detail}
              </p>
            </div>
          </div>
        </div>
      ) : null}

      <div>
        <label htmlFor={emailId} className="mb-1.5 block text-[13px] font-medium text-content-secondary">
          Correo de trabajo
        </label>
        <input
          id={emailId}
          name="email"
          type="email"
          autoComplete="email"
          required
          placeholder="tu@regrowcode.com"
          value={email}
          disabled={pending}
          onChange={(event) => setEmail(event.target.value)}
          aria-invalid={error || undefined}
          className={`h-11 w-full rounded-lg border border-line-strong bg-elevated px-3.5 text-sm text-content-primary outline-none transition placeholder:text-content-muted focus:border-accent-400 focus:ring-2 focus:ring-accent-400/25 disabled:cursor-wait disabled:opacity-70${invalid}`}
        />
      </div>

      <div>
        <div className="mb-1.5 flex items-center justify-between">
          <label htmlFor={passwordId} className="text-[13px] font-medium text-content-secondary">
            Contraseña
          </label>
          <span className="text-[12px] text-content-muted">¿Sin acceso? Pídelo al administrador</span>
        </div>
        <div className="relative">
          <input
            id={passwordId}
            name="password"
            type={showPassword ? "text" : "password"}
            autoComplete="current-password"
            required
            placeholder="••••••••••"
            value={password}
            disabled={pending}
            onChange={(event) => setPassword(event.target.value)}
            aria-invalid={error || undefined}
            aria-describedby={error ? `${passwordId}-error` : undefined}
            className={`h-11 w-full rounded-lg border border-line-strong bg-elevated px-3.5 pr-11 text-sm text-content-primary outline-none transition placeholder:text-content-muted focus:border-accent-400 focus:ring-2 focus:ring-accent-400/25 disabled:cursor-wait disabled:opacity-70${invalid}`}
          />
          <button
            type="button"
            onClick={() => setShowPassword((visible) => !visible)}
            className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-md text-content-muted transition-colors hover:bg-hover hover:text-content-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400"
            aria-label={showPassword ? "Ocultar contraseña" : "Mostrar contraseña"}
            aria-pressed={showPassword}
          >
            <EyeIcon className="h-4 w-4" />
          </button>
        </div>
        {error ? (
          <p id={`${passwordId}-error`} className="mt-1.5 text-[12px] text-danger-300">
            {LOGIN_FIELD_ERROR}
          </p>
        ) : null}
      </div>

      {/*
        Sesión corta por diseño (REG-52/contrato del backend): el token de
        acceso caduca en minutos y no se promete persistencia larga, así que
        NO se ofrece un control «Mantener la sesión abierta» sin efecto real.
      */}
      <p className="text-[12px] leading-relaxed text-content-muted">
        La sesión es corta por diseño: caduca sola al terminar el plazo del token.
      </p>

      <Button type="submit" variant="primary" size="lg" className="w-full" loading={pending}>
        {pending ? (
          <>
            <SpinnerIcon className="h-4 w-4 animate-spin" />
            Verificando acceso…
          </>
        ) : (
          <>
            Entrar al panel
            <ArrowRightIcon className="h-4 w-4" />
          </>
        )}
      </Button>

      <p className="flex select-none items-center justify-center gap-2 border-t border-line-subtle pt-5 text-[12px] text-content-muted">
        <LockIcon className="h-3.5 w-3.5" />
        Conexión cifrada · sesión protegida por la organización
      </p>
    </form>
  );
}
