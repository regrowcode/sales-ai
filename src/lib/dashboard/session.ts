/**
 * REG-51 · Sesión del dashboard sobre cookies (Next.js).
 *
 * La sesión es la cookie `rgw_session` (HttpOnly, SameSite=Lax, Secure en
 * producción) con el JWT de acceso emitido por el auth del stack. La
 * organización y el rol NUNCA llegan del cliente: se derivan de la membresía
 * del usuario autenticado bajo RLS (REG-48, `resolveOrganization`).
 *
 * Sin caché compartida: ninguna función memoíza entre peticiones. Para no
 * repetir la resolución dentro de UN mismo render, las páginas deben llamar
 * `requireViewer()`/`getViewer()` una vez y pasar el viewer a los loaders.
 */

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { resolveOrganization, type SessionInfo } from "@/lib/auth/session";
import {
  createUserDataClient,
  resolveRuntimeDataConfig,
  type DataClient,
  type DataClientConfig,
  type EnvMap,
} from "@/lib/data/client";
import { Repositories } from "@/lib/data/repositories";
import { SESSION_COOKIE, SessionRequiredError, decodeSessionClaims } from "./core";
import type { MemberRole, ViewerSummary } from "./types";

/** Viewer resuelto para este render: identidad + membresía + cliente RLS. */
export interface Viewer {
  /** Serializable: lo único que puede cruzar al cliente. */
  readonly summary: ViewerSummary;
  readonly userId: string;
  readonly organizationId: string;
  readonly role: MemberRole;
  /** Cliente de datos bajo el JWT del usuario; NUNCA se envía al cliente. */
  readonly db: DataClient;
}

/** Configuración de la Data API (fail-closed en AWS; loopback en local). */
export function dataConfig(env?: EnvMap): DataClientConfig {
  return resolveRuntimeDataConfig(env);
}

/**
 * Resuelve el viewer desde la cookie de sesión. Devuelve `null` cuando no hay
 * sesión válida (sin cookie, JWT caducado/inválido o sin membresía): todas
 * las causas se tratan igual, con mensaje genérico, para no revelar cuál
 * falló. Cada petición resuelve de nuevo; no hay estado compartido.
 */
export async function getViewer(): Promise<Viewer | null> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (typeof token !== "string" || token.length === 0) return null;
  const claims = decodeSessionClaims(token);
  if (claims === null) return null;

  const db = createUserDataClient(dataConfig(), token);
  try {
    const org = await resolveOrganization(db, claims.userId);
    const organization = await new Repositories(db, org.organizationId).getOrganization();
    return {
      summary: {
        userId: claims.userId,
        email: claims.email,
        name: claims.name,
        organizationId: org.organizationId,
        organizationName: organization.name,
        role: org.role,
      },
      userId: claims.userId,
      organizationId: org.organizationId,
      role: org.role,
      db,
    };
  } catch {
    // Token rechazado por la base o usuario sin membresía: acceso no válido.
    return null;
  }
}

/**
 * Viewer obligatorio para rutas privadas: redirige a `/acceso` cuando no hay
 * sesión válida. Es la puerta de acceso privado de /dashboard y detalle.
 */
export async function requireViewer(): Promise<Viewer> {
  const viewer = await getViewer();
  if (viewer === null) redirect("/acceso");
  return viewer;
}

/**
 * Sesión para Server Actions (mutaciones): exige cookie con claims válidos
 * o lanza `SessionRequiredError` (→ código `unauthorized` genérico). El
 * frontend usa ese código para redirigir a `/acceso`.
 */
export async function getActionSession(): Promise<SessionInfo> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  const claims = typeof token === "string" && token.length > 0 ? decodeSessionClaims(token) : null;
  if (token === undefined || claims === null) {
    throw new SessionRequiredError();
  }
  return {
    userId: claims.userId,
    ...(claims.email !== null ? { email: claims.email } : {}),
    ...(claims.name !== null ? { name: claims.name } : {}),
    token,
  };
}
