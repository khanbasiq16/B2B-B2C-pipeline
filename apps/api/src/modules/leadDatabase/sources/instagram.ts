import { env } from "../../../lib/env";
import { SourceError, type DiscoverySourceAdapter, type NormalizedBusiness, type SourceContext } from "./types";

/**
 * Instagram Business Discovery (Instagram Graph API with Facebook Login).
 * Enrichment only: it looks up ONE known professional account by username —
 * the API has no keyword or location search. Used for leads whose website
 * already links an Instagram profile. Needs your own Instagram professional
 * account id and a token with the required permissions.
 * https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/business-discovery
 */

export function instagramUsername(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (!/(^|\.)instagram\.com$/i.test(u.hostname)) return null;
    const name = u.pathname.split("/").filter(Boolean)[0];
    return name && /^[A-Za-z0-9._]{1,30}$/.test(name) && !["p", "reel", "explore", "accounts"].includes(name) ? name : null;
  } catch {
    return null;
  }
}

export const instagramAdapter: DiscoverySourceAdapter<never> = {
  id: "instagram_business",
  name: "Instagram Business Discovery",
  kind: "social",
  getSourceMetadata() {
    return {
      requiredEnv: ["INSTAGRAM_ACCESS_TOKEN", "INSTAGRAM_BUSINESS_ACCOUNT_ID"],
      rateLimit: "Meta platform rate limits (see response headers); 1 request per second enforced here",
      minIntervalMs: 1_000,
      terms: "Business/Creator accounts only, business-level fields only; age-gated accounts are not returned.",
      liveVerified: false,
      reliability: 0.7,
      role: "enrichment",
    };
  },
  async validateAvailability() {
    if (!env.INSTAGRAM_ACCESS_TOKEN || !env.INSTAGRAM_BUSINESS_ACCOUNT_ID) {
      return { available: false, reason: "INSTAGRAM_ACCESS_TOKEN and INSTAGRAM_BUSINESS_ACCOUNT_ID are required" };
    }
    return { available: true };
  },
  async search() {
    // Business Discovery cannot search; it only enriches known accounts.
    return { records: [], nextCursor: null };
  },
  normalize() {
    return null;
  },
  async fetchDetails(business: NormalizedBusiness, ctx: SourceContext) {
    const username = instagramUsername(business.social?.instagram);
    if (!username) return null;
    const fields = `business_discovery.username(${username}){username,name,biography,website,followers_count}`;
    const url = `https://graph.facebook.com/${env.META_GRAPH_API_VERSION}/${encodeURIComponent(env.INSTAGRAM_BUSINESS_ACCOUNT_ID)}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(env.INSTAGRAM_ACCESS_TOKEN)}`;
    const res = await ctx.fetch(url, { headers: { Accept: "application/json" } });
    const text = await res.text();
    if (res.status === 429 || res.status >= 500) throw new SourceError(`Instagram Graph API HTTP ${res.status}`, true);
    if (res.status !== 200) {
      // Not a professional account, or no access: not an error for the lead.
      return null;
    }
    const bd = (JSON.parse(text) as { business_discovery?: { name?: string; biography?: string; website?: string } }).business_discovery;
    if (!bd) return null;
    return {
      description: business.description ?? bd.biography?.slice(0, 500) ?? null,
      website: business.website ?? (bd.website && /^https?:\/\//i.test(bd.website) ? bd.website : null),
    };
  },
};
