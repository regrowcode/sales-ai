/**
 * Identidad y organización desde la sesión verificada.
 *
 * La organización se deriva de la membresía del usuario autenticado, nunca de
 * un id de organización enviado por el cliente (ADR 0001). La RLS garantiza
 * que un usuario solo puede leer su propia membresía, por lo que intentar
 * resolver la organización de otro usuario devuelve vacío.
 */

import { createClient } from "@aws-amplifygen3/backend-client-js";
import type { MemberRole } from "@/lib/domain/types";
import { ForbiddenError, toDomainError } from "@/lib/data/errors";
import type { DataClient, DataClientConfig } from "@/lib/data/client";
import { isLoopbackUrl } from "@/lib/data/client";

/** Sesión verificada: identidad + token JWT para operar bajo RLS. */
export interface SessionInfo {
  userId: string;
  email?: string;
  name?: string;
  token: string;
}

export interface OrganizationContext {
  organizationId: string;
  role: MemberRole;
}

/**
 * Autentica con email/contraseña y devuelve la sesión (JWT). Uso servidor y
 * en tests de integración. No expone credenciales ni el JWT en logs.
 */
export async function signInWithPassword(
  config: DataClientConfig,
  email: string,
  password: string,
): Promise<SessionInfo> {
  const client = createClient(config.url, config.publishableKey, {
    local: config.local ?? isLoopbackUrl(config.url),
  });
  const { error } = await client.auth.signIn.email({ email, password });
  if (error) {
    throw new ForbiddenError("credenciales inválidas");
  }
  const session = await client.auth.getSession();
  if (session.error || !session.data.session) {
    throw new ForbiddenError("no se pudo establecer la sesión");
  }
  const s = session.data.session;
  return {
    userId: s.user.id,
    email: s.user.email,
    name: s.user.name,
    token: s.access_token,
  };
}

/**
 * Devuelve las membresías del usuario autenticado. El filtro explícito por
 * `userId` (identidad verificada) evita depender de la RLS y garantiza que
 * nunca se resuelva la membresía de otro usuario.
 */
export async function listMemberships(
  db: DataClient,
  userId: string,
  signal?: AbortSignal,
): Promise<OrganizationContext[]> {
  const query = db
    .from("organization_member")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: true });
  const { data, error, status } = await (signal ? query.abortSignal(signal) : query);
  if (error) throw toDomainError({ code: error.code, status });
  return (data ?? []).map((m) => ({
    organizationId: m.organization_id,
    role: m.role as MemberRole,
  }));
}

/**
 * Resuelve el contexto de organización del usuario autenticado. Con varias
 * membresías prefiere la de `owner` y, si no, la primera. Lanza Forbidden si
 * el usuario no pertenece a ninguna organización.
 */
export async function resolveOrganization(
  db: DataClient,
  userId: string,
  signal?: AbortSignal,
): Promise<OrganizationContext> {
  const memberships = await listMemberships(db, userId, signal);
  if (memberships.length === 0) {
    throw new ForbiddenError("el usuario no pertenece a ninguna organización");
  }
  return memberships.find((m) => m.role === "owner") ?? memberships[0];
}
