import { normalizeDomain } from "@/lib/domain/validation";
import { parseHttpUrl } from "./http-policy";

export interface HunterResult {
  domain: string;
  title: string;
  website: string;
  source: string;
  observed_at: string;
  excerpt: string;
}

function text(value: unknown, max: number, collapse: boolean): string {
  if (typeof value !== "string" || value.length > max ||
      /\p{Cc}/u.test(value)) throw new Error("invalid fixture text");
  const cleaned = value.normalize("NFC").trim();
  if (!cleaned || cleaned.length > max) throw new Error("invalid fixture text");
  return collapse ? cleaned.replace(/\s+/gu, " ") : cleaned;
}

function fixtureUrl(value: unknown): URL {
  const url = parseHttpUrl(text(value, 2048, false));
  if (!/^(?:www\.)?[a-z0-9-]+\.hunter\.example$/u.test(url.hostname) || url.port || url.search) {
    throw new Error("only synthetic fixture URLs are supported");
  }
  return url;
}

function observation(value: unknown): string {
  // Strict attributable timestamp: require offset, reject rolled-over dates.
  const iso = text(value, 40, false);
  const parts = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u.exec(iso);
  if (!parts) throw new Error("invalid observation date");
  const day = new Date(`${parts[1]}T00:00:00Z`);
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== parts[1]) {
    throw new Error("invalid observation date");
  }
  const utc = new Date(iso).toISOString();
  if (!/^\d{4}-/u.test(utc) || utc.startsWith("0000-")) throw new Error("invalid observation date");
  return utc;
}

/** Enforce output bounds and provenance before any database writes. */
export function normalizeResults(raw: unknown, limits: { maxResults: number; maxBytes: number }): {
  rows: HunterResult[]; invalid: boolean;
} {
  if (!Array.isArray(raw) || raw.length > limits.maxResults) return { rows: [], invalid: true };
  let bytes = 0;
  let invalid = false;
  const rows: HunterResult[] = [];
  for (const value of raw) {
    try {
      const fields = [value.website, value.title, value.sourceUrl, value.observedAt, value.excerpt];
      for (const field of fields) {
        if (typeof field === "string") bytes += Buffer.byteLength(field);
      }
      if (bytes > limits.maxBytes) return { rows: [], invalid: true };
      const website = fixtureUrl(value.website);
      const source = fixtureUrl(value.sourceUrl);
      rows.push({
        domain: normalizeDomain(website.href).replace(/^www\./u, ""),
        title: text(value.title, 300, true),
        website: website.origin,
        source: source.href,
        observed_at: observation(value.observedAt),
        excerpt: text(value.excerpt, 4000, false),
      });
    } catch {
      invalid = true;
    }
  }
  return { rows, invalid };
}
