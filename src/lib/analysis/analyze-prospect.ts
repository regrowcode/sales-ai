import { randomUUID } from "node:crypto";
import { resolveOrganization, type SessionInfo } from "@/lib/auth/session";
import { createUserDataClient, type DataClientConfig } from "@/lib/data/client";
import { ConflictError, RateLimitedError, UnavailableError, toDomainError } from "@/lib/data/errors";
import { signHunterRequest } from "@/lib/data/hunter-authority";
import { ValidationError, validateIdempotencyKey } from "@/lib/domain/validation";
import { beforeAbort } from "@/lib/hunter/http-policy";
import { invalidReceipt, readResearch, readResult, uuid } from "./dto";
import {
  FakeDraftProvider, FakeResearchProvider, researchFitsBudget, wireBytes, type DraftInput, type ResearchInput,
} from "./providers";
import {
  DRAFT_THRESHOLD, MAX_OUTPUT_BYTES, PROVENANCE, draftText, findingsFor, groundedFacts, record, scoreFacts,
  type AnalysisFailure, type AnalysisResult, type Finding,
} from "./rules";

const DEFAULT_DEADLINE_MS = 3_000;
const CLEANUP_MS = 2_000;

class InvalidOutput extends Error {}
type Output = Pick<AnalysisResult, "score" | "scoreReasons"> & { findings: Finding[]; body: string | null };
const EMPTY: Output = { findings: [], score: null, scoreReasons: [], body: null };

function deadlineMs(): number {
  const value = process.env.PROSPECT_ANALYSIS_DEADLINE_MS ?? String(DEFAULT_DEADLINE_MS);
  const parsed = Number(value);
  if (!/^[0-9]{2,5}$/u.test(value) || parsed < 50 || parsed > 10_000) {
    throw new UnavailableError("plazo de análisis no configurado correctamente");
  }
  return parsed;
}

async function compute(input: ResearchInput, signal: AbortSignal): Promise<Output> {
  if (!researchFitsBudget(input)) return EMPTY;

  const facts = groundedFacts(input.domain, input.sources);
  const canonicalReferences = JSON.stringify(facts.map(({ signal, evidence }) => [signal, evidence.id]));
  const research = new FakeResearchProvider();
  const raw = await beforeAbort(signal, () => research.analyze(input, signal));
  // Require an exact wire match to the versioned, grounded references:
  // no fabricated IDs/claims, extra facts, missing facts or free-form text.
  if (typeof raw !== "string" || wireBytes(raw) > MAX_OUTPUT_BYTES || raw !== canonicalReferences) throw new InvalidOutput();

  const findings = findingsFor(facts);
  const signals = facts.map(({ signal }) => signal);
  const scoring = scoreFacts(facts);
  if (scoring.score === null || scoring.score < DRAFT_THRESHOLD) return { ...scoring, findings, body: null };

  // Contact can score without being mentioned in the draft. Only assertions
  // actually used by the draft are linked to the draft in the DB.
  const draftInput: DraftInput = { signals: signals.filter((criterion) => criterion !== "contact") };
  const draft = new FakeDraftProvider();
  const body = await beforeAbort(signal, () => draft.create(draftInput, signal));
  if (typeof body !== "string" || wireBytes(raw) + wireBytes(body) > MAX_OUTPUT_BYTES ||
      body !== draftText(draftInput.signals)) throw new InvalidOutput();
  return { ...scoring, findings, body };
}

/**
 * Server-only binding: call with an already verified session, never with
 * session/org/config taken from the operation DTO. There is no route/action.
 * Each invocation derives org under the user's JWT; the DB reauthorizes
 * each signed operation. No service_role client or retained credential.
 */
export function createProspectAnalysis(session: SessionInfo, config: DataClientConfig) {
  // The gateway returns lock timeouts as 503 + Retry-After. An automatic
  // retry reuses the already signed cutoff and can hide the original denial.
  // Only an explicit close/replay below may send a new request.
  const db = createUserDataClient({ ...config, retry: false }, session.token);
  const context = async (signal: AbortSignal) => {
    const { organizationId } = await beforeAbort(signal, () => resolveOrganization(db, session.userId, signal))
      .catch((error: unknown) => { throw signal.aborted ? new UnavailableError("plazo de análisis agotado") : toDomainError(error); });
    return organizationId.toLowerCase();
  };
  const proof = (fields: readonly string[]) => signHunterRequest(session.userId, fields);

  return {
    async analyzeProspect(input: unknown): Promise<AnalysisResult> {
      const args = record(input);
      if (!args || Object.keys(args).some((key) => key !== "prospectId" && key !== "idempotencyKey")) {
        throw new ValidationError("input", "entrada de análisis inválida");
      }
      const prospect = uuid(args.prospectId, "prospectId");
      const key = validateIdempotencyKey(args.idempotencyKey);
      const timeout = deadlineMs();
      const deadline = Date.now() + timeout;
      const signal = AbortSignal.timeout(timeout);
      const org = await context(signal);
      const token = randomUUID();
      const claim = await beforeAbort(signal, async () => {
        const { data, error, status } = await db.rpc("start_prospect_analysis", {
          p_organization_id: org, p_prospect_id: prospect, p_idempotency_key: key, p_claim_token: token,
          p_deadline_ms: deadline,
          ...proof(["analysis-start", org, prospect, token, key, String(deadline)]),
        }).abortSignal(signal);
        if (error?.code === "40900") throw new ConflictError("la clave de idempotencia ya se usó en otro prospecto");
        if (error) throw toDomainError({ code: error.code, status });
        return record(data);
      }).catch((error: unknown) => { throw signal.aborted ? new UnavailableError("plazo de análisis agotado") : toDomainError(error); });
      if (!claim) return invalidReceipt();
      if (claim.quotaExhausted === true) throw new RateLimitedError("cuota diaria de análisis agotada");
      const result = readResult(claim.result, prospect);
      if (claim.research === undefined) return result; // read-only replay, including running or expired.
      if (result.status !== "running") return invalidReceipt();

      const finish = async (output: Output | null, code: AnalysisFailure | null, cutoff: number, abort: AbortSignal) => {
        const payload = JSON.stringify(output);
        return beforeAbort(abort, async () => {
          const { data, error, status } = await db.rpc("finish_prospect_analysis", {
            p_organization_id: org, p_analysis_id: result.analysisId, p_claim_token: token,
            p_payload: payload, p_error_code: code, p_deadline_ms: cutoff,
            ...proof(["analysis-finish", org, result.analysisId, token, String(cutoff), code ?? "-", payload]),
          }).abortSignal(abort);
          if (error) throw toDomainError({ code: error.code, status });
          const reloaded = readResult(data, prospect);
          if (reloaded.analysisId !== result.analysisId || reloaded.status === "running") return invalidReceipt();
          return reloaded;
        });
      };
      const release = (code: AnalysisFailure) => finish(null, code, Date.now() + CLEANUP_MS, AbortSignal.timeout(CLEANUP_MS))
        .catch(() => { throw new UnavailableError("no se pudo confirmar el análisis"); });

      let output: Output;
      try {
        output = await compute(readResearch(claim.research), signal);
      } catch (error) {
        return release(signal.aborted ? "ANALYSIS_TIMEOUT" :
          error instanceof InvalidOutput || error instanceof UnavailableError ? "ANALYSIS_INVALID_OUTPUT" : "ANALYSIS_PROVIDER_FAILED");
      }
      if (signal.aborted || Date.now() >= deadline) return release("ANALYSIS_TIMEOUT");
      try {
        return await finish(output, null, deadline, signal);
      } catch {
        // If only acknowledgement was lost, finish returns the previously
        // committed terminal receipt rather than overwriting it.
        return release(signal.aborted || Date.now() >= deadline ? "ANALYSIS_TIMEOUT" : "ANALYSIS_PERSIST_FAILED");
      }
    },

    async reviewDraft(input: unknown) {
      const args = record(input);
      const decision = args?.decision;
      if (!args || Object.keys(args).some((key) => key !== "draftId" && key !== "decision") ||
          (decision !== "approved" && decision !== "rejected")) {
        throw new ValidationError("decision", "decisión de revisión inválida");
      }
      const draftId = uuid(args.draftId, "draftId");
      const signal = AbortSignal.timeout(deadlineMs());
      const org = await context(signal);
      return beforeAbort(signal, async () => {
        const { data, error, status } = await db.rpc("review_analysis_draft", {
          p_organization_id: org, p_draft_id: draftId, p_decision: decision,
          ...proof(["analysis-review", org, draftId, decision]),
        }).abortSignal(signal);
        if (error) throw toDomainError({ code: error.code, status });
        const value = record(data);
        if (value?.draftId !== draftId || value.status !== decision || value.provenance !== PROVENANCE) return invalidReceipt();
        return { draftId, status: decision, provenance: PROVENANCE };
      }).catch((error: unknown) => { throw signal.aborted ? new UnavailableError("plazo de revisión agotado") : toDomainError(error); });
    },
  };
}
