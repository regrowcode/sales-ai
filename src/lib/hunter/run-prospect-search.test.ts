import { afterEach, describe, expect, it, vi } from "vitest";
import type { Run } from "@/lib/domain/types";
import { normalizeResults } from "./normalize-results";
import { runProspectSearch } from "./run-prospect-search";
import { FakeSearchProvider, TransientSearchError, type SearchLimits } from "./search-provider";

const args = { campaignId: "aaaaaaaa-0000-0000-0000-000000000001", idempotencyKey: "unit" };
const running: Run = {
  id: "aaaaaaaa-0000-0000-0000-000000000002", organizationId: "11111111-1111-1111-1111-111111111111",
  campaignId: args.campaignId, idempotencyKey: args.idempotencyKey, status: "running",
  startedAt: "2026-12-17T12:00:00Z", createdAt: "2026-12-17T12:00:00Z", updatedAt: "2026-12-17T12:00:00Z",
  finishedAt: null, totalFound: null, totalScored: null, costEstimate: null, errorCode: null,
};
const limits: SearchLimits = {
  maxResults: 20, maxBytes: 4096, maxRequests: 1, maxRedirects: 0, maxQueries: 1,
  signal: new AbortController().signal,
};
type Repo = Parameters<typeof runProspectSearch>[0];
const repos = () => ({
  startHunter: vi.fn<Repo["startHunter"]>().mockResolvedValue({ run: running, query: "ficción", maxResults: 3 }),
  finishHunter: vi.fn<Repo["finishHunter"]>().mockResolvedValue({ ...running, status: "completed" }),
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("fake results and normalization", () => {
  it("reproduces the same offline data, trims sources and normalizes domain/title/date", async () => {
    const fake = new FakeSearchProvider();
    const result = await fake.search({ query: "sintética" }, limits);
    expect(await fake.search({ query: "sintética" }, limits)).toEqual(result);
    expect(await fake.search({ query: "sintética" }, { ...limits, maxResults: 1 })).toHaveLength(1);
    const normalized = normalizeResults(result, limits);
    expect(normalized.invalid).toBe(false);
    expect(normalized.rows[0]).toMatchObject({
      domain: "lumen.hunter.example", title: "Estudio Lumen (ficticio)",
      source: "https://lumen.hunter.example/fixture/perfil", observed_at: "2026-12-01T09:00:00.000Z",
    });
    expect(normalized.rows[1].domain).toBe(normalized.rows[0].domain);
    expect(normalized.rows[1].source).not.toBe(normalized.rows[0].source);
  });

  it("rejects source, date, text and overall output limit violations", async () => {
    const [valid] = await new FakeSearchProvider().search({ query: "sintética" }, limits);
    for (const malformed of [
      { ...valid, sourceUrl: "https://external.example/path" },
      { ...valid, observedAt: "2026-02-30T00:00:00Z" },
      { ...valid, observedAt: "2026-01-30" },
      { ...valid, excerpt: " \t " }, null,
    ]) {
      expect(normalizeResults([malformed, valid], limits)).toMatchObject({ invalid: true, rows: [expect.any(Object)] });
    }
    expect(normalizeResults([valid], { ...limits, maxBytes: 1 })).toEqual({ invalid: true, rows: [] });
    expect(normalizeResults([valid, valid], { ...limits, maxResults: 1 })).toEqual({ invalid: true, rows: [] });
  });
});

describe("search orchestration", () => {
  it("validates before storage and never calls the fake for denied claims or replays", async () => {
    const provider = vi.spyOn(FakeSearchProvider.prototype, "search");
    const repo = repos();
    await expect(runProspectSearch(repo, { ...args, campaignId: "invalid" })).rejects.toMatchObject({ field: "campaignId" });
    await expect(runProspectSearch(repo, { ...args, idempotencyKey: "" })).rejects.toMatchObject({ field: "idempotencyKey" });
    expect(repo.startHunter).not.toHaveBeenCalled();
    repo.startHunter.mockRejectedValueOnce(new Error("denied"));
    await expect(runProspectSearch(repo, args)).rejects.toThrow("denied");
    repo.startHunter.mockResolvedValueOnce({ run: running, query: null, maxResults: null });
    expect(await runProspectSearch(repo, args)).toEqual(running);
    expect(provider).not.toHaveBeenCalled();
    expect(repo.finishHunter).not.toHaveBeenCalled();
  });

  it("retries only transient errors, at most once, and persists controlled errors", async () => {
    const provider = vi.spyOn(FakeSearchProvider.prototype, "search")
      .mockRejectedValue(new TransientSearchError("redacted"));
    const repo = repos();
    await runProspectSearch(repo, args);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(repo.finishHunter).toHaveBeenLastCalledWith(running.id, expect.any(String), [], "SEARCH_PROVIDER_FAILED");
    provider.mockClear().mockRejectedValue(new Error("redacted"));
    await runProspectSearch(repo, args);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it("enforces a shared deadline even when an adapter ignores cancellation", async () => {
    vi.useFakeTimers();
    const repo = repos();
    const provider = vi.spyOn(FakeSearchProvider.prototype, "search")
      .mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        throw new TransientSearchError();
      })
      .mockImplementationOnce(() => new Promise(() => {}));
    const pending = runProspectSearch(repo, args);
    await vi.advanceTimersByTimeAsync(2000);
    await pending;
    expect(provider).toHaveBeenCalledTimes(2);
    expect(repo.finishHunter).toHaveBeenLastCalledWith(running.id, expect.any(String), [], "SEARCH_TIMEOUT");
  });

  it("attempts a controlled terminal result when batch persistence fails", async () => {
    const repo = repos();
    repo.finishHunter.mockRejectedValueOnce(new Error("redacted"));
    await runProspectSearch(repo, args);
    expect(repo.finishHunter).toHaveBeenCalledTimes(2);
    const claimToken = repo.startHunter.mock.calls[0][2];
    expect(repo.finishHunter).toHaveBeenLastCalledWith(running.id, claimToken, [], "SEARCH_PERSIST_FAILED");
  });
});
