/**
 * REG-51 · Núcleo de operaciones de las Server Actions.
 *
 * Funciones puras de "orquestación de backend" que NO tocan cookies ni
 * headers: reciben la sesión verificada y la configuración de datos como
 * argumentos explícitos. Esto permite probarlas contra el stack local real
 * (tests de integración) sin simular el contexto de Next.js.
 *
 * Cada operación:
 *  1. Valida la entrada con el contrato exacto (claves, UUID, idempotencia).
 *  2. Deriva la organización de la SESIÓN (REG-48), jamás del DTO.
 *  3. Delega en los módulos aprobados REG-49/REG-50 (fixtures sintéticos,
 *     cero consumo externo, cuotas y plazos de la base).
 *
 * La revisión de borradores se restringe al owner aquí Y en la RPC
 * `review_analysis_draft` (defensa en profundidad).
 */

import { resolveOrganization, signInWithPassword, type SessionInfo } from "@/lib/auth/session";
import { createUserDataClient, type DataClientConfig } from "@/lib/data/client";
import { ForbiddenError } from "@/lib/data/errors";
import { Repositories } from "@/lib/data/repositories";
import { runProspectSearch as hunterRunProspectSearch } from "@/lib/hunter/run-prospect-search";
import { createProspectAnalysis } from "@/lib/analysis/analyze-prospect";
import type { AnalysisResult } from "@/lib/analysis/rules";
import {
  validateAnalyzeProspectInput,
  validateLoginInput,
  validateReviewDraftInput,
  validateRunProspectSearchInput,
  type LoginCoreInput,
} from "./core";
import type { ReviewDraftOutput, ReviewDecision, RunSummary } from "./types";

/**
 * Login con email/contraseña (REG-48). Credenciales erróneas → ForbiddenError
 * con mensaje genérico (sin enumeración de usuarios). El JWT resultante lo
 * guarda la acción en la cookie segura; aquí no se toca ninguna cookie.
 */
export async function loginOp(
  config: DataClientConfig,
  input: unknown,
): Promise<SessionInfo> {
  const args: LoginCoreInput = validateLoginInput(input);
  return signInWithPassword(config, args.email, args.password);
}

/**
 * Inicio manual de búsqueda (REG-49, fixtures). Idempotente por
 * (organización, clave); una ejecución activa GLOBAL bloquea nuevas; la cuota
 * diaria la exige la base. Solo crea la ejecución; NADA se programa aquí
 * (el scheduler permanece apagado).
 */
export async function runProspectSearchOp(
  session: SessionInfo,
  config: DataClientConfig,
  input: unknown,
): Promise<RunSummary> {
  const args = validateRunProspectSearchInput(input);
  const db = createUserDataClient(config, session.token);
  const org = await resolveOrganization(db, session.userId);
  const repos = new Repositories(db, org.organizationId, session.userId);
  const run = await hunterRunProspectSearch(repos, args);
  return {
    runId: run.id,
    status: run.status,
    totalFound: run.totalFound,
    totalScored: run.totalScored,
    costEstimate: run.costEstimate,
    errorCode: run.errorCode,
  };
}

/**
 * Análisis de un prospecto (REG-50, fixtures). El módulo de análisis deriva
 * la organización bajo el JWT del usuario, aplica idempotencia, cuota y
 * plazo, y devuelve el resultado oficial ya validado.
 */
export async function analyzeProspectOp(
  session: SessionInfo,
  config: DataClientConfig,
  input: unknown,
): Promise<AnalysisResult> {
  const args = validateAnalyzeProspectInput(input);
  return createProspectAnalysis(session, config).analyzeProspect(args);
}

/**
 * Revisión de un borrador oficial: SOLO el owner. La comprobación de rol se
 * hace con la membresía derivada de la sesión ANTES de llamar a la RPC, que
 * vuelve a exigir owner en la base (`is_org_owner`).
 */
export async function reviewDraftOp(
  session: SessionInfo,
  config: DataClientConfig,
  input: unknown,
): Promise<ReviewDraftOutput> {
  const args = validateReviewDraftInput(input);
  const db = createUserDataClient(config, session.token);
  const org = await resolveOrganization(db, session.userId);
  if (org.role !== "owner") {
    throw new ForbiddenError("solo el owner puede revisar borradores");
  }
  const output = await createProspectAnalysis(session, config).reviewDraft(args);
  // Normalización explícita al contrato público (el módulo REG-50 ya validó
  // la decisión contra el mismo enum).
  return { draftId: output.draftId, status: output.status as ReviewDecision, provenance: "synthetic" };
}
