import type { DiscoveryLocation } from "../../../db/schema";
import type { TargetCategory } from "../classification/taxonomy";

/** One concrete search a source runs: one location with the job's terms. */
export interface DiscoveryQuery {
  industry: string | null;
  category: string | null;
  keywords: string[];
  location: DiscoveryLocation;
  requireWebsite: boolean;
  /** Upper bound of records wanted from this call. */
  limit: number;
  /** Seed URLs (url_list source only). */
  seedUrls?: string[];
  /** Business types the job wants (contractors, suppliers, …); shapes the generated search phrasings. */
  businessTypes?: TargetCategory[] | null;
}

/** What a search provider said about a result: kept with the record so classification can use it. */
export interface SearchMeta {
  source: string;
  /** The exact phrasing that found it. */
  query: string;
  /** 1-based position in that search's results. */
  rank: number | null;
  title?: string | null;
  url?: string | null;
  snippet?: string | null;
  /** Short description (Wikipedia/Wikidata description). */
  description?: string | null;
  /** Encyclopedic classes ("hotel chain", "U.S. state"). */
  instanceOf?: string[];
  /** Encyclopedic industries ("roofing"). */
  industries?: string[];
  /** Human-readable country evidence ("Wikidata country/HQ: US"). */
  countryEvidence?: string[];
  /** Country codes that are facts about the business (not the searched location). */
  sourceCountries?: string[];
}

/** Common shape every source normalizes into before deduplication. */
export interface NormalizedBusiness {
  /** Stable id within the source (e.g. osm:node/123, brave:acme.com). */
  externalId: string;
  sourceUrl?: string | null;
  companyName: string;
  website?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  countryCode?: string | null;
  postalCode?: string | null;
  category?: string | null;
  description?: string | null;
  social?: Record<string, string>;
  /** True when companyName is only a guess (e.g. from a page title or domain). */
  nameIsGuess?: boolean;
  /** Search provider metadata (keyword sources). */
  searchMeta?: SearchMeta;
}

export interface SourcePage<Raw = unknown> {
  records: Raw[];
  /** Opaque cursor for the next page of the same query, or null when done. */
  nextCursor: unknown | null;
  /** What was searched, for the live log. */
  label?: string;
}

export interface SourceMetadata {
  /** Environment variables the source needs (names only). */
  requiredEnv: string[];
  rateLimit: string;
  /** Minimum gap between two requests to this source, across all workers. */
  minIntervalMs: number;
  attribution?: string;
  terms: string;
  /** Has a real request against the live service been verified? */
  liveVerified: boolean;
  /** 0–1, used by lead scoring. */
  reliability: number;
  /** Search sources discover businesses; enrichment sources only add details. */
  role: "discovery" | "enrichment";
}

export interface HttpResponseLike {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export interface SourceContext {
  /** SSRF-safe fetch (injectable in tests). */
  fetch: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<HttpResponseLike>;
  /** Non-secret per-source configuration from discovery_sources.config. */
  config: Record<string, unknown>;
  userAgent: string;
}

export interface Availability {
  available: boolean;
  reason?: string;
}

export class SourceError extends Error {
  constructor(
    message: string,
    /** Worth retrying later (rate limit, timeout, 5xx). */
    public retryable: boolean
  ) {
    super(message);
    this.name = "SourceError";
  }
}

export interface DiscoverySourceAdapter<Raw = unknown> {
  readonly id: string;
  readonly name: string;
  readonly kind: "search" | "map" | "directory" | "social" | "seed" | "website";
  getSourceMetadata(): SourceMetadata;
  validateAvailability(ctx: SourceContext): Promise<Availability>;
  search(query: DiscoveryQuery, cursor: unknown | null, ctx: SourceContext): Promise<SourcePage<Raw>>;
  normalize(raw: Raw, query: DiscoveryQuery): NormalizedBusiness | null;
  /** Optional enrichment of an already discovered business. */
  fetchDetails?(business: NormalizedBusiness & { social?: Record<string, string> }, ctx: SourceContext): Promise<Partial<NormalizedBusiness> | null>;
}
