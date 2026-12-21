export interface SearchInput {
  query: string;
}

export interface SearchLimits {
  maxResults: number;
  maxQueries: number;
  maxRequests: number;
  maxRedirects: number;
  maxBytes: number;
  signal: AbortSignal;
}

export interface SearchResult {
  website: string;
  title: string;
  sourceUrl: string;
  observedAt: string;
  excerpt: string;
}

export interface SearchProvider {
  search(input: SearchInput, limits: SearchLimits): Promise<readonly SearchResult[]>;
}

/** Only explicitly transient failures can retry, in the same user request. */
export class TransientSearchError extends Error {}

const FIXTURES: readonly SearchResult[] = [
  {
    website: "https://WWW.Lumen.hunter.example./",
    title: "  Estudio   Lumen (ficticio) ",
    sourceUrl: "https://lumen.hunter.example/fixture/perfil#resumen",
    observedAt: "2026-12-01T10:00:00+01:00",
    excerpt: "Ficha sintética: somos una agencia digital en España.",
  },
  {
    website: "https://lumen.hunter.example/equipo",
    title: "Estudio Lumen (ficticio)",
    sourceUrl: "https://lumen.hunter.example/fixture/servicios",
    observedAt: "2026-12-01T09:00:00Z",
    excerpt: "Ficha sintética: buscamos un socio white-label para desarrollo web.",
  },
  {
    website: "https://delta.hunter.example/",
    title: "Taller Delta (ficticio)",
    sourceUrl: "https://delta.hunter.example/fixture/perfil",
    observedAt: "2026-12-02T09:00:00Z",
    excerpt: "Ficha sintética: no buscamos un socio white-label para desarrollo web.",
  },
  {
    website: "https://delta.hunter.example/",
    title: "Taller Delta (ficticio)",
    sourceUrl: "https://delta.hunter.example/fixture/agencia",
    observedAt: "2026-12-02T09:00:00Z",
    excerpt: "Ficha sintética: somos una agencia digital en España.",
  },
];

/** Fixed synthetic sample for any nonempty campaign query, not a live search. */
export class FakeSearchProvider implements SearchProvider {
  async search(input: SearchInput, limits: SearchLimits): Promise<readonly SearchResult[]> {
    limits.signal.throwIfAborted();
    if (!input.query.trim() || limits.maxQueries < 1) return [];
    return FIXTURES.slice(0, limits.maxResults).map((row) => ({ ...row }));
  }
}
