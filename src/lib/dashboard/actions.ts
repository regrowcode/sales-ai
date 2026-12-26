"use server";

/**
 * REG-51 · Server Actions del dashboard.
 *
 * Superficie de mutación del frontend (`"use server"`: todo export es una
 * función async invocable desde el cliente). Cada acción:
 *
 *  1. Verifica el ORIGEN de la petición contra el host atendido (defensa en
 *     profundidad sobre la protección CSRF propia de Next.js).
 *  2. Resuelve la sesión desde la cookie segura (nunca identidad del DTO).
 *  3. Delega en `ops` con la entrada validada contra el contrato exacto.
 *  4. Devuelve `ActionResult` serializable; los fallos se traducen con
 *     `toActionFailure` a un CÓDIGO de la allowlist (sin mensajes: el
 *     frontend mapea códigos a copys fijos, así nada del servidor —stack,
 *     SQL, detalles del proveedor— puede llegar a la pantalla).
 *
 * Acciones: `login`/`logout` para `/acceso`; `runProspectSearch`,
 * `analyzeProspect` y `reviewDraft` (owner) para el dashboard. Ninguna envía
 * mensajes: el borrador se copia a mano desde el detalle.
 *
 * El scheduler NO está cableado: `runProspectSearch` solo crea la ejecución
 * manual solicitada; no hay ejecución programada en este contrato.
 */

import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { ForbiddenError, RateLimitedError, UnavailableError } from "@/lib/data/errors";
import {
  LOGIN_MAX_ATTEMPTS,
  LOGIN_WINDOW_MS,
  FixedWindowLimiter,
  clearedSessionCookieSpec,
  decodeSessionClaims,
  loginAttemptKey,
  requestHost,
  sameOrigin,
  sessionCookieSpec,
  toActionFailure,
  validateLoginInput,
} from "./core";
import { dataConfig, getActionSession } from "./session";
import { analyzeProspectOp, loginOp, reviewDraftOp, runProspectSearchOp } from "./ops";
import type {
  ActionResult,
  AnalysisSummary,
  AnalyzeProspectInput,
  LoginInput,
  LoginOutput,
  ReviewDraftInput,
  ReviewDraftOutput,
  RunProspectSearchInput,
  RunSummary,
} from "./types";

// Limitador de intentos de login por proceso (una instancia en el MVP).
// Clave hasheada IP+email: un atacante solo se bloquea a sí mismo.
const loginLimiter = new FixedWindowLimiter(LOGIN_MAX_ATTEMPTS, LOGIN_WINDOW_MS);

async function assertSameOriginRequest(): Promise<void> {
  const h = await headers();
  const origin = h.get("origin");
  const host = requestHost(h.get("x-forwarded-host"), h.get("host"));
  if (!sameOrigin(origin, host)) {
    throw new ForbiddenError("origen no permitido");
  }
}

function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

// ---------------------------------------------------------------------------
// /acceso · login y logout
// ---------------------------------------------------------------------------

export async function login(input: LoginInput): Promise<ActionResult<LoginOutput>> {
  try {
    await assertSameOriginRequest();
    const args = validateLoginInput(input);
    const h = await headers();
    const limiterKey = loginAttemptKey(h.get("x-forwarded-for"), args.email);
    const attempt = loginLimiter.attempt(limiterKey);
    if (!attempt.allowed) {
      throw new RateLimitedError("demasiados intentos de acceso; inténtalo más tarde");
    }
    const session = await loginOp(dataConfig(), args);
    const claims = decodeSessionClaims(session.token);
    if (claims === null) {
      throw new UnavailableError("no se pudo establecer la sesión");
    }
    // Cookie segura: HttpOnly + SameSite=Lax + Path=/ + Secure en producción.
    // El TTL se deriva del `exp` real del JWT.
    (await cookies()).set(sessionCookieSpec(session.token, claims, isProduction()));
    loginLimiter.reset(limiterKey);
    return {
      ok: true,
      data: {
        userId: session.userId,
        email: session.email ?? null,
        name: session.name ?? null,
        redirectTo: "/dashboard",
      },
    };
  } catch (error) {
    return toActionFailure(error);
  }
}

export async function logout(): Promise<void> {
  // Acción de formulario (`<form action={logout}>`): devuelve void y deja
  // que el flujo de navegación siga (sin sesión, /dashboard redirige a
  // /acceso). Un fallo sube al error boundary del frontend; nunca se filtra
  // detalle del proveedor (los errores internos ya son allowlist).
  await assertSameOriginRequest();
  (await cookies()).set(clearedSessionCookieSpec(isProduction()));
}

// ---------------------------------------------------------------------------
// /dashboard · acciones del contrato REG-51
// ---------------------------------------------------------------------------

export async function runProspectSearch(
  input: RunProspectSearchInput,
): Promise<ActionResult<RunSummary>> {
  try {
    await assertSameOriginRequest();
    const session = await getActionSession();
    const summary = await runProspectSearchOp(session, dataConfig(), input);
    revalidatePath("/dashboard");
    return { ok: true, data: summary };
  } catch (error) {
    return toActionFailure(error);
  }
}

export async function analyzeProspect(
  input: AnalyzeProspectInput,
): Promise<ActionResult<AnalysisSummary>> {
  try {
    await assertSameOriginRequest();
    const session = await getActionSession();
    const result = await analyzeProspectOp(session, dataConfig(), input);
    revalidatePath(`/dashboard/prospectos/${result.prospectId}`);
    revalidatePath("/dashboard");
    return { ok: true, data: result };
  } catch (error) {
    return toActionFailure(error);
  }
}

export async function reviewDraft(
  input: ReviewDraftInput,
): Promise<ActionResult<ReviewDraftOutput>> {
  try {
    await assertSameOriginRequest();
    const session = await getActionSession();
    const output = await reviewDraftOp(session, dataConfig(), input);
    // La ruta de detalle se identifica por prospecto, no por borrador; el
    // frontend hace router.refresh() tras la acción, así que basta el
    // listado (los contadores de borradores cambian con la decisión).
    revalidatePath("/dashboard");
    return { ok: true, data: output };
  } catch (error) {
    return toActionFailure(error);
  }
}
