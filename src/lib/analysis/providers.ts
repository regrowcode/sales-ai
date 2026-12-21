import {
  MAX_EVIDENCE, MAX_INPUT_BYTES, SYNTHETIC_DOMAIN, draftText, groundedFacts, type Fact, type Source,
} from "./rules";

export interface ResearchInput { domain: string; sources: readonly Source[] }
export interface DraftInput { signals: readonly Fact["signal"][] }

export const wireBytes = (wire: string) => Buffer.byteLength(wire, "utf8");
const draftInputReserve = wireBytes(JSON.stringify({ signals: ["intent", "fit", "contact"] } satisfies DraftInput));

export function researchFitsBudget(input: ResearchInput): boolean {
  return SYNTHETIC_DOMAIN.test(input.domain) && input.sources.length > 0 && input.sources.length <= MAX_EVIDENCE &&
    wireBytes(JSON.stringify(input)) + draftInputReserve <= MAX_INPUT_BYTES;
}

// Wire outputs are bounded text before parsing/validation. These deterministic
// fakes do not interpret instructions, call fetch, or use credentials.
export interface ResearchProvider {
  analyze(input: ResearchInput, signal: AbortSignal): Promise<string>;
}
export interface DraftProvider {
  create(input: DraftInput, signal: AbortSignal): Promise<string>;
}

export class FakeResearchProvider implements ResearchProvider {
  async analyze(input: ResearchInput, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    return JSON.stringify(groundedFacts(input.domain, input.sources).map(({ signal, evidence }) => [signal, evidence.id]));
  }
}

export class FakeDraftProvider implements DraftProvider {
  async create(input: DraftInput, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    return draftText(input.signals);
  }
}
