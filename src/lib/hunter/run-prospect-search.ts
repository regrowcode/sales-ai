import { randomUUID } from "node:crypto";
import type { Repositories } from "@/lib/data/repositories";
import type { Run } from "@/lib/domain/types";
import { ValidationError, validateIdempotencyKey } from "@/lib/domain/validation";
import { beforeAbort, HttpPolicyError } from "./http-policy";
import { normalizeResults, type HunterResult } from "./normalize-results";
import { FakeSearchProvider, TransientSearchError, type SearchLimits, type SearchResult } from "./search-provider";

const MAX_QUERIES = 2; // Both attempts are reserved atomically by start_hunter.
const PROVIDER_DEADLINE_MS = 2_000;

/** Server-side only. Repositories must be bound to the verified session and
 * its organization. No provider selection from arguments or environment. */
export async function runProspectSearch(
  repos: Pick<Repositories, "startHunter" | "finishHunter">, input: unknown,
): Promise<Run> {
  const args = input as Record<string, unknown> | null;
  const campaignId = args?.campaignId;
  if (typeof input !== "object" || typeof campaignId !== "string" ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(campaignId)) {
    throw new ValidationError("campaignId", "campaignId debe ser un UUID");
  }
  const key = validateIdempotencyKey(args?.idempotencyKey);
  const claimToken = randomUUID();
  const claim = await repos.startHunter(campaignId, key, claimToken);
  if (claim.query === null) return claim.run;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_DEADLINE_MS);
  const limits: SearchLimits = {
    maxResults: claim.maxResults, maxQueries: 1, maxRequests: 1, maxRedirects: 0,
    maxBytes: 32 * 1024, signal: controller.signal,
  };
  let rows: HunterResult[] = [];
  let errorCode: string | null = null;
  try {
    const provider = new FakeSearchProvider();
    let raw: readonly SearchResult[] = [];
    for (let attempt = 1; attempt <= MAX_QUERIES; attempt++) {
      try {
        raw = await beforeAbort(limits.signal, () => provider.search({ query: claim.query }, limits));
        break;
      } catch (error) {
        if (!(error instanceof TransientSearchError) || attempt === MAX_QUERIES || limits.signal.aborted) {
          throw error;
        }
      }
    }
    const normalized = normalizeResults(raw, limits);
    rows = normalized.rows;
    if (normalized.invalid) errorCode = "SEARCH_INVALID_RESULTS";
  } catch (error) {
    errorCode = controller.signal.aborted || (error instanceof HttpPolicyError && error.code === "TIMEOUT")
      ? "SEARCH_TIMEOUT"
      : "SEARCH_PROVIDER_FAILED";
  } finally {
    clearTimeout(timer);
    controller.abort();
  }

  try {
    return await repos.finishHunter(claim.run.id, claimToken, rows.map((row) => ({ ...row })), errorCode);
  } catch {
    // Batch rollback on DB failure. If only its acknowledgement was lost,
    // this idempotent terminal RPC returns the already-committed outcome.
    return await repos.finishHunter(claim.run.id, claimToken, [], errorCode ?? "SEARCH_PERSIST_FAILED");
  }
}
