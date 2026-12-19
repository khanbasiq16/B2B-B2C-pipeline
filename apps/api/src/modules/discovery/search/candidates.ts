import { normalizeDomain } from "../../../lib/cleaning";
import { isDirectoryDomain } from "./directories";
import type { LocalResult, ParsedSerp, SponsoredResult } from "./serpParser";

export type SourceType = "ORGANIC_SEARCH" | "GOOGLE_SEARCH_SPONSORED" | "GOOGLE_LOCAL_PACK";

/** One result from a captured page, before it is matched against leads. */
export interface SearchCandidate {
  sourceType: SourceType;
  position: number;
  title: string | null;
  snippet: string | null;
  url: string | null;
  domain: string | null;
  /** Homepage URL the crawler starts from. */
  website: string | null;
  companyName: string | null;
  /** E.164 phone shown on the results page (local pack only). */
  phone: string | null;
  skipReason: string | null;
  details: Record<string, unknown> | null;
  ad?: SponsoredResult;
  local?: LocalResult;
}

/** "Acme Roofing | Dallas Roof Repair" → "Acme Roofing". */
export function nameFromTitle(title: string | null | undefined): string | null {
  if (!title) return null;
  const first = title.split(/\s[|–—•·:]\s|\s-\s/)[0].trim();
  return first.length >= 2 && first.length <= 120 ? first : null;
}

function homepage(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Turns a parsed results page into lead candidates. Sponsored results come
 * first (they carry advertiser evidence), then local-pack places, then
 * organic results. Results on directory/social domains and repeats of a
 * domain already seen on the page are marked skipped but still returned, so
 * every observation can be recorded.
 */
export function candidatesFromSerp(serp: ParsedSerp): SearchCandidate[] {
  const out: SearchCandidate[] = [];
  const seenDomains = new Set<string>();

  const add = (c: Omit<SearchCandidate, "skipReason">, noUrlReason = "no usable URL") => {
    let skipReason: string | null = null;
    if (!c.domain) skipReason = noUrlReason;
    else if (isDirectoryDomain(c.domain)) skipReason = "directory, marketplace or social site";
    else if (seenDomains.has(c.domain)) skipReason = "same domain already on this page";
    if (c.domain && !skipReason) seenDomains.add(c.domain);
    out.push({ ...c, skipReason });
  };

  for (const ad of serp.sponsored) {
    const domain = normalizeDomain(ad.landingPageUrl ?? undefined) ?? normalizeDomain(ad.displayUrl?.split(/\s|›/)[0]);
    const website = homepage(ad.landingPageUrl) ?? (domain ? `https://${domain}` : null);
    add({
      sourceType: "GOOGLE_SEARCH_SPONSORED",
      position: ad.position,
      title: ad.headline,
      snippet: ad.description,
      url: ad.landingPageUrl,
      domain,
      website,
      companyName: ad.advertiserName ?? nameFromTitle(ad.headline) ?? domain,
      phone: null,
      details: { region: ad.region, adStatus: ad.status },
      ad,
    });
  }

  for (const place of serp.local) {
    const domain = normalizeDomain(place.website ?? undefined);
    add(
      {
        sourceType: "GOOGLE_LOCAL_PACK",
        position: place.position,
        title: place.name,
        snippet: null,
        url: place.website,
        domain,
        website: homepage(place.website),
        companyName: place.name,
        phone: place.phone,
        details: { cid: place.cid, phone: place.phone, rating: place.rating, reviewCount: place.reviewCount },
        local: place,
      },
      "no website link shown for this place"
    );
  }

  for (const r of serp.organic) {
    const domain = normalizeDomain(r.url);
    add({
      sourceType: "ORGANIC_SEARCH",
      position: r.position,
      title: r.title,
      snippet: r.snippet,
      url: r.url,
      domain,
      website: homepage(r.url),
      companyName: nameFromTitle(r.title) ?? domain,
      phone: null,
      details: r.displayUrl ? { displayUrl: r.displayUrl } : null,
    });
  }
  return out;
}
