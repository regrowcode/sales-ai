import { UnavailableError } from "@/lib/data/errors";
import { ValidationError } from "@/lib/domain/validation";
import {
  DRAFT_THRESHOLD, FAILURE_CODES, HYPOTHESIS, MAX_EVIDENCE, PROVENANCE, SCORE_VERSION, UUID,
  findingsFor, groundedFacts, record, scoreFacts, validDate, type AnalysisFailure, type AnalysisResult, type Fact, type Finding,
} from "./rules";
import type { ResearchInput } from "./providers";

export function uuid(input: unknown, field: string): string {
  if (typeof input !== "string" || !UUID.test(input)) throw new ValidationError(field, `${field} debe ser un UUID`);
  return input.toLowerCase();
}

export function invalidReceipt(): never { throw new UnavailableError("respuesta de análisis inválida"); }

function isId(x: unknown): x is string { return typeof x === "string" && UUID.test(x); }

export function readResearch(value: unknown): ResearchInput {
  const input = record(value);
  if (!input || typeof input.domain !== "string" || input.domain.length > 512 ||
      !Array.isArray(input.sources) || input.sources.length > MAX_EVIDENCE + 1) return invalidReceipt();
  const sources = input.sources.map((value) => {
    const source = record(value);
    if (!source || !isId(source.id) || typeof source.sourceUrl !== "string" || source.sourceUrl.length > 2048 ||
        typeof source.excerpt !== "string" || source.excerpt.length > 8000 || !validDate(source.observedAt)) {
      return invalidReceipt();
    }
    return { id: source.id, sourceUrl: source.sourceUrl, excerpt: source.excerpt,
      observedAt: new Date(source.observedAt).toISOString() };
  });
  // Identical observations are budgeted once, with a stable canonical ID.
  const unique = new Map<string, typeof sources[number]>();
  for (const source of sources) {
    const key = JSON.stringify([source.sourceUrl, source.observedAt, source.excerpt]);
    const old = unique.get(key);
    if (!old || source.id < old.id) unique.set(key, source);
  }
  return { domain: input.domain, sources: [...unique.values()] };
}

function readFinding(value: unknown): Finding {
  const finding = record(value);
  const e = record(finding?.evidence);
  if (!finding || !e || !isId(e.id) || !validDate(e.observedAt) ||
      typeof e.quote !== "string" || typeof e.sourceUrl !== "string" || e.sourceUrl.length > 2048) return invalidReceipt();
  const domain = /^https?:\/\/(?:www\.)?([a-z0-9-]+\.hunter\.example)\//u.exec(e.sourceUrl)?.[1];
  if (!domain) return invalidReceipt();
  const [fact] = groundedFacts(domain, [{ id: e.id, sourceUrl: e.sourceUrl, excerpt: e.quote, observedAt: e.observedAt }]);
  if (finding.kind === "hypothesis" && finding.claim === HYPOTHESIS && fact?.signal === "fit") {
    return { kind: "hypothesis", claim: HYPOTHESIS, evidence: fact.evidence };
  }
  if (finding.kind !== "fact" || !fact || fact.signal !== finding.signal || fact.claim !== finding.claim) return invalidReceipt();
  return fact;
}

export function readResult(value: unknown, prospectId: string): AnalysisResult {
  const result = record(value);
  if (!result || !isId(result.analysisId) || result.prospectId !== prospectId ||
      result.provenance !== PROVENANCE || result.scoreVersion !== SCORE_VERSION ||
      (result.draftId !== null && !isId(result.draftId))) return invalidReceipt();
  const { status, errorCode, scoreReasons: suppliedReasons, findings: suppliedFindings } = result;
  if (!Array.isArray(suppliedFindings) || suppliedFindings.length > 4 ||
      !Array.isArray(suppliedReasons) || suppliedReasons.length > 4) return invalidReceipt();
  if (status !== "scored" && status !== "insufficient_evidence" && status !== "failed" && status !== "running") return invalidReceipt();
  if (status === "failed" ? !FAILURE_CODES.includes(errorCode as AnalysisFailure) : errorCode !== null) return invalidReceipt();
  const findings = suppliedFindings.map(readFinding);
  const facts = findings.filter((finding): finding is Fact => finding.kind === "fact");
  if (new Set(facts.map(({ signal }) => signal)).size !== facts.length ||
      JSON.stringify(findings) !== JSON.stringify(findingsFor(facts)) ||
      ((status === "failed" || status === "running") && findings.length !== 0)) return invalidReceipt();
  const { score, scoreReasons } = scoreFacts(facts);
  if ((status === "scored") !== (score !== null) || result.score !== score ||
      (result.draftId !== null) !== (score !== null && score >= DRAFT_THRESHOLD) ||
      suppliedReasons.length !== scoreReasons.length || !scoreReasons.every((reason, i) => {
        const supplied = record(suppliedReasons[i]);
        return supplied?.signal === reason.signal && supplied.reason === reason.reason &&
          supplied.points === reason.points && supplied.evidenceId === reason.evidenceId;
      })) return invalidReceipt();
  return { analysisId: result.analysisId, prospectId, status, findings, score, scoreReasons, draftId: result.draftId,
    provenance: PROVENANCE, scoreVersion: SCORE_VERSION, errorCode: errorCode as AnalysisFailure | null };
}
