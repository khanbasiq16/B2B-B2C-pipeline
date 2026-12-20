import { env } from "../../../lib/env";
import { normalizeDomain } from "../../../lib/cleaning";
import { isDirectoryDomain } from "../../discovery/search/directories";
import { nameFromTitle } from "../../discovery/search/candidates";
import { stripTracking } from "../../discovery/search/serpParser";
import { SourceError, type DiscoveryQuery, type DiscoverySourceAdapter, type NormalizedBusiness, type SourceContext } from "./types";
import { webSearchQueries } from "../classification/queries";

/**
 * Brave Search API (an independent web index with an official, keyed API —
 * no scraping of Google result pages). Enabled with
 * SEARCH_PROVIDER=brave and SEARCH_PROVIDER_API_KEY.
 * Endpoint and fields per https://api.search.brave.com/app/documentation .
 */

export interface BraveResult {
  title?: string;
  url?: string;
  description?: string;
  /** Added by search(): the phrasing and 1-based position that found this result. */
  _query?: string;
  _rank?: number;
}

const ENDPOINT = "https://api.search.brave.com/res/v1/web/search";
const PAGE_SIZE = 20;
const MAX_PAGES_PER_PHRASING = 2;

export const braveSearchAdapter: DiscoverySourceAdapter<BraveResult> = {
  id: "brave_search",
  name: "Brave Search API",
  kind: "search",
  getSourceMetadata() {
    return {
      requiredEnv: ["SEARCH_PROVIDER=brave", "SEARCH_PROVIDER_API_KEY"],
      rateLimit: "Plan-dependent (free plan ~1 request/second); 1 request per 1.1 s enforced here",
      minIntervalMs: 1_100,
      terms: "Brave Search API terms apply; results are used to find company websites, which are then crawled directly.",
      liveVerified: false,
      reliability: 0.6,
      role: "discovery",
    };
  },
  async validateAvailability() {
    if (env.SEARCH_PROVIDER !== "brave") return { available: false, reason: "SEARCH_PROVIDER is not 'brave'" };
    if (!env.SEARCH_PROVIDER_API_KEY) return { available: false, reason: "SEARCH_PROVIDER_API_KEY is not set" };
    return { available: true };
  },
  async search(query: DiscoveryQuery, cursor: unknown, ctx: SourceContext) {
    // Cursor: which generated phrasing, and which result page of it.
    const c = typeof cursor === "object" && cursor !== null ? (cursor as { v: number; o: number }) : { v: 0, o: 0 };
    const place = [query.location.city, query.location.state].filter(Boolean).join(", ") || null;
    const phrasings = webSearchQueries({ keywords: query.keywords, category: query.category, industry: query.industry, countryCode: query.location.countryCode, countryName: query.location.country, place, businessTypes: query.businessTypes });
    const q = phrasings[c.v] ?? phrasings[0] ?? "";
    const offset = c.o;
    const params = new URLSearchParams({ q, count: String(PAGE_SIZE), offset: String(offset) });
    if (query.location.countryCode) params.set("country", query.location.countryCode.toUpperCase());
    const res = await ctx.fetch(`${ENDPOINT}?${params}`, {
      headers: { Accept: "application/json", "X-Subscription-Token": env.SEARCH_PROVIDER_API_KEY },
    });
    if (res.status === 429) throw new SourceError("Brave Search rate limit (429)", true);
    if (res.status === 401 || res.status === 403) throw new SourceError(`Brave Search rejected the API key (HTTP ${res.status})`, false);
    if (res.status !== 200) throw new SourceError(`Brave Search HTTP ${res.status}`, res.status >= 500);
    const json = JSON.parse(await res.text()) as { web?: { results?: BraveResult[] }; query?: { more_results_available?: boolean } };
    const records = json.web?.results ?? [];
    const more = records.length === PAGE_SIZE && offset < MAX_PAGES_PER_PHRASING - 1 && json.query?.more_results_available !== false;
    const next = more ? { v: c.v, o: offset + 1 } : c.v + 1 < phrasings.length ? { v: c.v + 1, o: 0 } : null;
    // Keep the phrasing and position with each result: classification and logs use them.
    return { records: records.map((r, i) => ({ ...r, _query: q, _rank: offset * PAGE_SIZE + i + 1 })), nextCursor: next, label: q };
  },
  normalize(r: BraveResult, query: DiscoveryQuery): NormalizedBusiness | null {
    if (!r.url) return null;
    let origin: string;
    try {
      origin = new URL(r.url).origin;
    } catch {
      return null;
    }
    const domain = normalizeDomain(origin);
    if (!domain || isDirectoryDomain(domain)) return null;
    return {
      externalId: `brave:${domain}`,
      sourceUrl: stripTracking(r.url),
      companyName: nameFromTitle(r.title) ?? domain,
      nameIsGuess: true,
      website: origin,
      description: r.description?.replace(/<[^>]+>/g, "").slice(0, 500) ?? null,
      // The searched location and category are what was asked for, not facts about this result:
      // country comes from the crawl (address, phone), never from the query.
      searchMeta: {
        source: "brave_search",
        query: r._query ?? "",
        rank: r._rank ?? null,
        title: r.title ?? null,
        url: stripTracking(r.url),
        snippet: r.description?.replace(/<[^>]+>/g, "").slice(0, 500) ?? null,
        countryEvidence: query.location.countryCode ? [`search restricted to ${query.location.countryCode} (not evidence of location)`] : [],
      },
    };
  },
};
