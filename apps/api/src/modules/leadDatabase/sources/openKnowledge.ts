import { normalizeDomain } from "../../../lib/cleaning";
import { isDirectoryDomain } from "../../discovery/search/directories";
import { knowledgeSearchQueries } from "../classification/queries";
import { cached } from "./context";
import { SourceError, type DiscoveryQuery, type DiscoverySourceAdapter, type NormalizedBusiness, type SourceContext } from "./types";

/**
 * Keyword search over open knowledge bases: Wikipedia full-text search finds
 * articles about companies matching the generated queries, and Wikidata gives
 * each company's official website (P856) and country (P17 / P159). Both are
 * public APIs whose usage policy permits automated, rate-limited requests
 * with a descriptive User-Agent (https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_User-Agent_Policy,
 * https://www.mediawiki.org/wiki/API:Etiquette). No search-engine result pages
 * are requested. Coverage: companies notable enough to have an article —
 * established brands and manufacturers, not every small workshop.
 */

const WP_API = "https://en.wikipedia.org/w/api.php";
const WD_API = "https://www.wikidata.org/w/api.php";
/** extracts (intro text) are served for at most 20 pages per request. */
const PAGE_SIZE = 20;
const CACHE_TTL = 7 * 24 * 3600;
const MAX_LAG_RETRIES = 3;
/** Overridable in tests. */
export const timing = { sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)) };
const sleep = (ms: number) => timing.sleep(ms);

export interface KnowledgeRecord {
  title: string;
  description: string | null;
  qid: string;
  website: string;
  /** ISO 3166-1 alpha-2 codes from P17 (country) and P159 (HQ location's country, when it is a country). */
  countryCodes: string[];
  query: string;
  /** Position in the search results (1 = first). */
  rank?: number;
  /** First sentences of the article. */
  extract?: string | null;
  /** Wikidata "instance of" (P31) labels, e.g. "hotel chain", "U.S. state". */
  instanceOf?: string[];
  /** Wikidata "industry" (P452) labels, e.g. "roofing". */
  industries?: string[];
}

interface Cursor {
  v: number;
}

/** Search phrasings for Wikipedia: company-shaped, business-type-aware, restricted to company articles where possible. */
export function knowledgeQueries(q: DiscoveryQuery): string[] {
  const cc = q.location.countryCode?.toUpperCase() ?? null;
  const place = [q.location.city, q.location.state].filter(Boolean).join(", ") || null;
  return knowledgeSearchQueries({ keywords: q.keywords, category: q.category, industry: q.industry, countryCode: cc, countryName: q.location.country, place, businessTypes: q.businessTypes }, 12);
}

async function getJson(ctx: SourceContext, base: string, params: Record<string, string>, attempt = 0): Promise<any> {
  // maxlag on Wikipedia (database replica lag). Wikidata's maxlag also counts the
  // query-service lag, which throttles editing bots and is often minutes long;
  // it says nothing about these read-only entity lookups, so it is not sent there.
  const lag: Record<string, string> = base === WP_API ? { maxlag: "5" } : {};
  const url = `${base}?${new URLSearchParams({ ...params, format: "json", formatversion: "2", ...lag })}`;
  const res = await ctx.fetch(url, { headers: { "User-Agent": ctx.userAgent, Accept: "application/json", "Api-User-Agent": ctx.userAgent } });
  let json: any = null;
  if (res.status === 200) {
    try {
      json = JSON.parse(await res.text());
    } catch {
      throw new SourceError("Wikimedia API returned non-JSON", true);
    }
  }
  // Replication lag / throttling: wait as asked (Retry-After), a few times, before handing back to the job's backoff.
  const busy = res.status === 429 || res.status === 503 || json?.error?.code === "maxlag";
  if (busy && attempt < MAX_LAG_RETRIES) {
    const after = Number(res.headers.get("retry-after"));
    await sleep(Math.min(30, Number.isFinite(after) && after > 0 ? after : 5) * 1000);
    return getJson(ctx, base, params, attempt + 1);
  }
  if (busy) throw new SourceError(json?.error?.code === "maxlag" ? "Wikimedia API lagging (maxlag)" : `Wikimedia API busy (HTTP ${res.status})`, true);
  if (res.status >= 500) throw new SourceError(`Wikimedia API HTTP ${res.status}`, true);
  if (res.status !== 200) throw new SourceError(`Wikimedia API HTTP ${res.status}`, false);
  if (json?.error) throw new SourceError(`Wikimedia API error: ${json.error.info ?? json.error.code}`, false);
  return json;
}

const claimIds = (claims: any, prop: string): string[] =>
  (claims?.[prop] ?? []).map((c: any) => c?.mainsnak?.datavalue?.value?.id).filter((x: unknown): x is string => typeof x === "string");
const claimStrings = (claims: any, prop: string): string[] =>
  (claims?.[prop] ?? [])
    .filter((c: any) => c?.rank !== "deprecated")
    .map((c: any) => c?.mainsnak?.datavalue?.value)
    .filter((x: unknown): x is string => typeof x === "string");

/** Classes (P31) that are never a business: people, works, events, places, products, teams. */
const NOT_BUSINESS_CLASSES = new Set([
  "Q5", // human
  "Q95074", "Q15632617", "Q15773347", // fictional character / human / film character
  "Q11424", "Q5398426", "Q482994", "Q7366", "Q7725634", "Q571", "Q7889", "Q134556", "Q1004", // film, TV series, album, song, literary work, book, video game, single, comics
  "Q215380", "Q5741069", // musical group, rock band
  "Q3231690", "Q59773381", "Q1420", // automobile model, automobile model series, car
  "Q1656682", "Q18608583", "Q27020041", // event, recurring sporting event, sports season
  "Q476028", "Q847017", "Q13406554", // football club, sports club, sports competition
  "Q1048525", "Q515", "Q6256", "Q3624078", // golf course, city, country, sovereign state
  "Q4167836", "Q13442814", // Wikimedia category, scholarly article
]);
/** Properties only people, creative works or products have. */
const NOT_BUSINESS_PROPS = ["P569", "P21", "P577", "P57", "P175", "P86", "P50", "P176"]; // birth, sex, publication, director, performer, composer, author, manufacturer

/** True when the Wikidata item looks like an organization (company, brand, manufacturer…), not a person/work/product. */
export function looksLikeOrganization(claims: any): boolean {
  if (NOT_BUSINESS_PROPS.some((p) => (claims?.[p] ?? []).length > 0)) return false;
  return !claimIds(claims, "P31").some((id) => NOT_BUSINESS_CLASSES.has(id));
}

/** One Wikipedia search → companies with an official website. */
export async function searchKnowledge(query: string, ctx: SourceContext): Promise<KnowledgeRecord[]> {
  return cached("open_knowledge_v3", { query }, CACHE_TTL, async () => {
    const wp = await getJson(ctx, WP_API, {
      action: "query",
      generator: "search",
      gsrsearch: query,
      gsrlimit: String(PAGE_SIZE),
      gsrnamespace: "0",
      prop: "pageprops|description|extracts",
      ppprop: "wikibase_item",
      exintro: "1",
      explaintext: "1",
      exsentences: "3",
      exlimit: String(PAGE_SIZE),
    });
    const pages: any[] = wp?.query?.pages ?? [];
    const withItem = pages.filter((p) => p?.pageprops?.wikibase_item);
    if (withItem.length === 0) return [];
    const wd = await getJson(ctx, WD_API, { action: "wbgetentities", ids: withItem.map((p) => p.pageprops.wikibase_item).join("|"), props: "claims" });
    const entities: Record<string, any> = wd?.entities ?? {};

    // Resolve country items (P17, and P159 HQ when it is itself a country) to ISO codes.
    const countryItems = new Set<string>();
    for (const e of Object.values(entities)) for (const id of [...claimIds(e?.claims, "P17"), ...claimIds(e?.claims, "P159")]) countryItems.add(id);
    const iso = await countryCodes([...countryItems], ctx);
    // Labels of the classes (P31) and industries (P452): the strongest evidence of what each result is.
    const labelItems = new Set<string>();
    for (const e of Object.values(entities)) for (const id of [...claimIds(e?.claims, "P31"), ...claimIds(e?.claims, "P452")]) labelItems.add(id);
    const labels = await itemLabels([...labelItems], ctx);

    const out: KnowledgeRecord[] = [];
    for (const p of withItem) {
      const e = entities[p.pageprops.wikibase_item];
      const site = claimStrings(e?.claims, "P856")[0];
      if (!site || !looksLikeOrganization(e?.claims)) continue;
      const codes = [...new Set([...claimIds(e?.claims, "P17"), ...claimIds(e?.claims, "P159")].map((id) => iso[id]).filter(Boolean))] as string[];
      out.push({
        title: p.title,
        description: p.description ?? null,
        qid: p.pageprops.wikibase_item,
        website: site,
        countryCodes: codes,
        query,
        rank: typeof p.index === "number" ? p.index : undefined,
        extract: typeof p.extract === "string" ? p.extract.replace(/\s+/g, " ").trim().slice(0, 700) : null,
        instanceOf: claimIds(e?.claims, "P31").map((id) => labels[id]).filter(Boolean),
        industries: claimIds(e?.claims, "P452").map((id) => labels[id]).filter(Boolean),
      });
    }
    return out;
  });
}

async function itemLabels(ids: string[], ctx: SourceContext): Promise<Record<string, string>> {
  if (ids.length === 0) return {};
  return cached("wikidata_labels", ids.slice().sort(), 30 * 24 * 3600, async () => {
    const out: Record<string, string> = {};
    for (let i = 0; i < ids.length; i += 50) {
      const wd = await getJson(ctx, WD_API, { action: "wbgetentities", ids: ids.slice(i, i + 50).join("|"), props: "labels", languages: "en" });
      for (const [id, e] of Object.entries<any>(wd?.entities ?? {})) {
        const label = e?.labels?.en?.value;
        if (typeof label === "string") out[id] = label;
      }
    }
    return out;
  });
}

async function countryCodes(ids: string[], ctx: SourceContext): Promise<Record<string, string>> {
  if (ids.length === 0) return {};
  return cached("wikidata_iso", ids.slice().sort(), 30 * 24 * 3600, async () => {
    const out: Record<string, string> = {};
    for (let i = 0; i < ids.length; i += 50) {
      const wd = await getJson(ctx, WD_API, { action: "wbgetentities", ids: ids.slice(i, i + 50).join("|"), props: "claims" });
      for (const [id, e] of Object.entries<any>(wd?.entities ?? {})) {
        const code = claimStrings(e?.claims, "P297")[0]; // ISO 3166-1 alpha-2: only countries have it
        if (code) out[id] = code.toUpperCase();
      }
    }
    return out;
  });
}

export const openKnowledgeAdapter: DiscoverySourceAdapter<KnowledgeRecord> = {
  id: "open_knowledge",
  name: "Keyword search: Wikipedia + Wikidata",
  kind: "search",
  getSourceMetadata() {
    return {
      requiredEnv: [],
      rateLimit: "1 request per second (Wikimedia API etiquette: serial requests, descriptive User-Agent, maxlag)",
      minIntervalMs: 1_000,
      attribution: "Company facts from Wikidata (CC0) and Wikipedia (CC BY-SA)",
      terms: "Wikimedia API usage policy: automated, rate-limited access with a descriptive User-Agent is allowed. Finds notable companies only; their websites are then crawled directly.",
      liveVerified: true,
      reliability: 0.7,
      role: "discovery",
    };
  },
  async validateAvailability() {
    return { available: true };
  },
  async search(query: DiscoveryQuery, cursor: unknown, ctx: SourceContext) {
    const variants = knowledgeQueries(query);
    const v = typeof cursor === "object" && cursor !== null && typeof (cursor as Cursor).v === "number" ? (cursor as Cursor).v : 0;
    if (variants.length === 0) throw new SourceError("no keyword, category or industry to search for", false);
    if (v >= variants.length) return { records: [], nextCursor: null };
    const records = await searchKnowledge(variants[v], ctx);
    return { records, nextCursor: v + 1 < variants.length ? ({ v: v + 1 } satisfies Cursor) : null, label: variants[v] };
  },
  normalize(r: KnowledgeRecord, query: DiscoveryQuery): NormalizedBusiness | null {
    let origin: string;
    try {
      origin = new URL(r.website).origin;
    } catch {
      return null;
    }
    const domain = normalizeDomain(origin);
    if (!domain || isDirectoryDomain(domain)) return null;
    const wanted = query.location.countryCode?.toUpperCase();
    // Country from Wikidata (country / HQ), never from what the job searched for.
    const cc = wanted && r.countryCodes.includes(wanted) ? wanted : r.countryCodes[0] ?? null;
    return {
      externalId: `wikidata:${r.qid}`,
      sourceUrl: `https://www.wikidata.org/wiki/${r.qid}`,
      companyName: r.title.replace(/\s*\((company|brand|clothing|firm|manufacturer|American company)\)$/i, ""),
      website: origin,
      description: r.description,
      countryCode: cc,
      country: cc && cc === wanted ? query.location.country ?? null : null,
      // No category: the job's category is what was searched for, not a fact about this business.
      category: null,
      searchMeta: {
        source: "open_knowledge",
        query: r.query,
        rank: r.rank ?? null,
        title: r.title,
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, "_"))}`,
        snippet: r.extract ?? null,
        description: r.description,
        instanceOf: r.instanceOf ?? [],
        industries: r.industries ?? [],
        countryEvidence: r.countryCodes.map((c) => `Wikidata country/HQ: ${c}`),
        sourceCountries: r.countryCodes,
      },
    };
  },
};
