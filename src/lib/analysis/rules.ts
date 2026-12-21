export const PROVENANCE = "synthetic" as const;
export const SCORE_VERSION = "reg50-v1" as const;
export const DRAFT_THRESHOLD = 70;
export const DRAFT_PREFIX = "[BORRADOR SINTÉTICO · NO ENVIAR]";
export const HYPOTHESIS = "La agencia podría evaluar un socio externo; no hay intención acreditada.";

export const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
export const SYNTHETIC_DOMAIN = /^[a-z0-9-]+\.hunter\.example$/u;
export const MAX_EVIDENCE = 20;
export const MAX_INPUT_BYTES = 3_000;
export const MAX_OUTPUT_BYTES = 1_000;

export interface Source {
  id: string;
  sourceUrl: string;
  observedAt: string;
  excerpt: string;
}

const CRITERIA = [
  { signal: "intent", points: 40, reason: "Búsqueda explícita de socio white-label de desarrollo web." },
  { signal: "fit", points: 30, reason: "Agencia digital en España: encaje con el segmento experimental." },
  { signal: "evidence", points: 20, reason: "Al menos un hecho con cita, URL y fecha de Hunter." },
  { signal: "contact", points: 10, reason: "Formulario público de contacto comercial en el dominio propio." },
] as const;

type FactSignal = "intent" | "fit" | "contact";
type Citation = Omit<Source, "excerpt"> & { quote: string };
export interface Fact {
  kind: "fact";
  signal: FactSignal;
  claim: string;
  evidence: Citation;
}
export type Finding = Fact | { kind: "hypothesis"; claim: typeof HYPOTHESIS; evidence: Citation };
export type ScoreReason = typeof CRITERIA[number] & { evidenceId: string };
export const FAILURE_CODES = ["ANALYSIS_TIMEOUT", "ANALYSIS_INVALID_OUTPUT", "ANALYSIS_PROVIDER_FAILED", "ANALYSIS_PERSIST_FAILED"] as const;
export type AnalysisFailure = typeof FAILURE_CODES[number];
export interface AnalysisResult {
  analysisId: string;
  prospectId: string;
  status: "running" | "failed" | "insufficient_evidence" | "scored";
  findings: Finding[];
  score: number | null;
  scoreReasons: ScoreReason[];
  draftId: string | null;
  provenance: typeof PROVENANCE;
  scoreVersion: typeof SCORE_VERSION;
  errorCode: AnalysisFailure | null;
}

export function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

export function validDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/u.test(value) && Number.isFinite(Date.parse(value));
}

export function sourceOnDomain(sourceUrl: string, domain: string): boolean {
  if (sourceUrl.length > 2048) return false;
  const host = /^https?:\/\/([a-z0-9.-]+)\/[^\s#?]*$/u.exec(sourceUrl)?.[1];
  return host === domain || host === `www.${domain}`;
}

// Entire, affirmative first-person fixture statements, on the prospect's own
// synthetic host. Never extract from free text (even a positive-looking
// substring of a negation, quote, example, imperative or mixed instruction).
function statements(domain: string): Record<FactSignal, string> {
  return {
    intent: "Ficha sintética: buscamos un socio white-label para desarrollo web.",
    fit: "Ficha sintética: somos una agencia digital en España.",
    contact: `Ficha sintética: nuestro formulario público de contacto comercial es https://${domain}/contacto.`,
  };
}

export function groundedFacts(domain: string, sources: readonly Source[]): Fact[] {
  if (!SYNTHETIC_DOMAIN.test(domain)) return [];
  const text = statements(domain);
  // Pick a stable single witness per dimension. Neither ordering nor adding
  // the same row can affect the score or multiply points.
  const ordered = [...sources].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return (["intent", "fit", "contact"] as const).flatMap((signal) => {
    const witness = ordered.find((source) =>
      source.excerpt === text[signal] && sourceOnDomain(source.sourceUrl, domain));
    if (!witness) return [];
    return [{
      kind: "fact",
      signal,
      claim: CRITERIA.find((rule) => rule.signal === signal)!.reason,
      evidence: { id: witness.id, sourceUrl: witness.sourceUrl, observedAt: witness.observedAt, quote: witness.excerpt },
    }];
  });
}

export function findingsFor(facts: readonly Fact[]): Finding[] {
  const fit = facts.find(({ signal }) => signal === "fit");
  return fit && !facts.some(({ signal }) => signal === "intent")
    ? [...facts, { kind: "hypothesis", claim: HYPOTHESIS, evidence: fit.evidence }]
    : [...facts];
}

export function scoreFacts(facts: readonly Fact[]): Pick<AnalysisResult, "score" | "scoreReasons"> {
  const bySignal = new Map<FactSignal, Fact>();
  for (const fact of facts) {
    const previous = bySignal.get(fact.signal);
    if (!previous || fact.evidence.id < previous.evidence.id) bySignal.set(fact.signal, fact);
  }
  const basis = bySignal.get("intent") ?? bySignal.get("fit");
  if (!basis) return { score: null, scoreReasons: [] };
  const scoreReasons = CRITERIA.flatMap((rule) => {
    const fact = rule.signal === "evidence" ? basis : bySignal.get(rule.signal);
    return fact ? [{ ...rule, evidenceId: fact.evidence.id }] : [];
  });
  return { score: scoreReasons.reduce((sum, reason) => sum + reason.points, 0), scoreReasons };
}

export function draftText(signals: readonly FactSignal[]): string {
  return `${DRAFT_PREFIX}\nHola, vimos vuestra búsqueda de un socio white-label de desarrollo web` +
    `${signals.includes("fit") ? " para vuestra agencia digital" : ""}. ` +
    "¿Os interesaría una conversación para evaluar si Regrowcode puede colaborar?";
}
