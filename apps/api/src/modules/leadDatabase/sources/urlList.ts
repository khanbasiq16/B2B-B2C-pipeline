import { normalizeDomain } from "../../../lib/cleaning";
import type { DiscoveryQuery, DiscoverySourceAdapter, NormalizedBusiness } from "./types";

/**
 * Seed list: company websites the user already has. Needs no credentials,
 * so it is the dependable way to fill the Lead Database; every site then goes
 * through the same crawl, extraction, validation, dedupe and scoring.
 */
export const urlListAdapter: DiscoverySourceAdapter<string> = {
  id: "url_list",
  name: "Website list (seed URLs)",
  kind: "seed",
  getSourceMetadata() {
    return {
      requiredEnv: [],
      rateLimit: "No external API; websites are crawled with per-domain delays",
      minIntervalMs: 0,
      terms: "Only list sites you are allowed to crawl; robots.txt is honoured.",
      liveVerified: true,
      reliability: 0.8,
      role: "discovery",
    };
  },
  async validateAvailability() {
    return { available: true };
  },
  async search(query: DiscoveryQuery) {
    // Seeds are location-independent; return them all once.
    const seen = new Set<string>();
    const records = (query.seedUrls ?? []).filter((u) => {
      const d = normalizeDomain(u);
      if (!d || seen.has(d)) return false;
      seen.add(d);
      return true;
    });
    return { records, nextCursor: null };
  },
  normalize(raw: string, query: DiscoveryQuery): NormalizedBusiness | null {
    const withProto = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    let origin: string;
    try {
      origin = new URL(withProto).origin;
    } catch {
      return null;
    }
    const domain = normalizeDomain(origin);
    if (!domain) return null;
    return {
      externalId: `url:${domain}`,
      sourceUrl: origin,
      companyName: domain,
      nameIsGuess: true,
      website: origin,
      city: query.location.city ?? null,
      state: query.location.state ?? null,
      country: query.location.country ?? null,
      countryCode: query.location.countryCode ?? null,
      category: query.category ?? query.industry ?? null,
    };
  },
};
