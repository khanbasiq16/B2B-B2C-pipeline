import { env } from "../../../lib/env";
import { cached } from "./context";
import { SourceError, type DiscoveryQuery, type DiscoverySourceAdapter, type NormalizedBusiness, type SourceContext } from "./types";

/**
 * OpenStreetMap via the Overpass API. Data © OpenStreetMap contributors,
 * licensed ODbL — attribution is shown wherever these leads are displayed
 * and source history keeps the OSM object link.
 *
 * The public overpass-api.de instance asks automated/high-volume users to
 * run their own instance; set OVERPASS_API_URL for production. Requests are
 * serialized per source (OVERPASS_MIN_INTERVAL_MS) and cached for 24 h.
 */

export interface OverpassElement {
  type: "node" | "way" | "relation";
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

type TagFilter = [string, string];

/** OVERPASS_API_URL may hold several comma-separated servers, tried in order. */
export function overpassUrls(raw: string = env.OVERPASS_API_URL): string[] {
  return raw.split(",").map((u) => u.trim()).filter(Boolean);
}

function hostLabel(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

async function runOverpass(url: string, ql: string, ctx: SourceContext): Promise<OverpassElement[]> {
  const res = await ctx.fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": ctx.userAgent, Accept: "application/json" },
    body: `data=${encodeURIComponent(ql)}`,
    // The query allows the server 90 s ([timeout:90]); a state-wide search often needs 60+ s on the main server.
    signal: AbortSignal.timeout(120_000),
  });
  if (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) {
    throw new SourceError(`Overpass busy (HTTP ${res.status})`, true);
  }
  if (res.status !== 200) throw new SourceError(`Overpass HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`, res.status >= 500);
  let json: { elements?: OverpassElement[]; remark?: string };
  const raw = await res.text();
  try {
    json = JSON.parse(raw);
  } catch {
    // Overpass reports server-side failures as an HTML page with status 200; keep its message for the log.
    const why = raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").match(/(Error|runtime error|remark)[^.]{0,140}/i)?.[0];
    throw new SourceError(`Overpass returned non-JSON${why ? ` (${why.trim()})` : ""}`, true);
  }
  if (json.remark && /timed out|out of memory|runtime error/i.test(json.remark)) throw new SourceError(`Overpass: ${json.remark.slice(0, 200)}`, true);
  return json.elements ?? [];
}

/** Business keywords → OSM tags. Extend as needed; unmatched terms fall back to a name search. */
const CATEGORY_TAGS: { re: RegExp; tags: TagFilter[] }[] = [
  { re: /\b(it|software|saas|tech(nology)?|web ?develop|app develop|developer|shopify)\b/i, tags: [["office", "it"], ["office", "software"], ["office", "company"]] },
  { re: /\b(digital marketing|marketing|advertis|seo|media agency|creative agency)\b/i, tags: [["office", "advertising_agency"], ["office", "marketing"]] },
  { re: /\b(construction|contractor|builder|building)\b/i, tags: [["office", "construction_company"], ["craft", "builder"]] },
  { re: /\broof/i, tags: [["craft", "roofer"]] },
  { re: /\bhvac|heating|air condition/i, tags: [["craft", "hvac"]] },
  { re: /\bpaint(er|ing)/i, tags: [["craft", "painter"]] },
  { re: /\blandscap|garden/i, tags: [["craft", "gardener"]] },
  { re: /\bcarpent|joiner/i, tags: [["craft", "carpenter"]] },
  { re: /\b(auto repair|mechanic|car repair)/i, tags: [["shop", "car_repair"]] },
  { re: /\b(gym|fitness)/i, tags: [["leisure", "fitness_centre"]] },
  { re: /\b(salon|hairdress|barber)/i, tags: [["shop", "hairdresser"]] },
  { re: /\bveterin/i, tags: [["amenity", "veterinary"]] },
  { re: /\b(pharmac|chemist)/i, tags: [["amenity", "pharmacy"]] },
  { re: /\bplumb/i, tags: [["craft", "plumber"]] },
  { re: /\belectric/i, tags: [["craft", "electrician"]] },
  { re: /\breal estate|realtor|estate agen|property/i, tags: [["office", "estate_agent"]] },
  { re: /\b(law|lawyer|attorney|legal)\b/i, tags: [["office", "lawyer"]] },
  { re: /\baccount(ant|ing)|bookkeep/i, tags: [["office", "accountant"]] },
  { re: /\binsurance\b/i, tags: [["office", "insurance"]] },
  { re: /\b(clothing|apparel|garment|textile)\b/i, tags: [["shop", "clothes"], ["craft", "tailor"], ["industrial", "textile"]] },
  { re: /\bmanufactur|factory\b/i, tags: [["man_made", "works"], ["industrial", "factory"]] },
  { re: /\bwholesale|supplier|distributor\b/i, tags: [["shop", "wholesale"], ["office", "company"]] },
  { re: /\b(restaurant|cafe|food)\b/i, tags: [["amenity", "restaurant"], ["amenity", "cafe"]] },
  { re: /\bhotel\b/i, tags: [["tourism", "hotel"]] },
  { re: /\bdent(ist|al)\b/i, tags: [["amenity", "dentist"], ["healthcare", "dentist"]] },
  { re: /\b(clinic|doctor|medical)\b/i, tags: [["amenity", "clinic"], ["amenity", "doctors"]] },
  { re: /\b(consult(ing|ancy)?)\b/i, tags: [["office", "consulting"]] },
  { re: /\blogistic|freight|shipping|courier\b/i, tags: [["office", "logistics"]] },
];

const esc = (v: string) => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

export function tagsForQuery(q: DiscoveryQuery): { tags: TagFilter[]; nameTerms: string[] } {
  // Specific terms first; the broad industry (e.g. a group like "Home Services")
  // only counts when nothing more specific was given.
  const specific = [q.category, ...q.keywords].filter((t): t is string => Boolean(t && t.trim()));
  const terms = specific.length > 0 ? specific : [q.industry].filter((t): t is string => Boolean(t && t.trim()));
  const tags = new Map<string, TagFilter>();
  const unmatched: string[] = [];
  for (const term of terms) {
    const hit = CATEGORY_TAGS.filter((c) => c.re.test(term));
    if (hit.length === 0) unmatched.push(term.trim());
    for (const h of hit) for (const t of h.tags) tags.set(t.join("="), t);
  }
  return { tags: [...tags.values()], nameTerms: tags.size === 0 ? unmatched.slice(0, 3) : [] };
}

/** Builds Overpass QL for one location. Exported for tests. */
export function buildOverpassQuery(q: DiscoveryQuery, limit: number): string {
  const { tags, nameTerms } = tagsForQuery(q);
  if (tags.length === 0 && nameTerms.length === 0) throw new SourceError("no searchable industry, category or keyword", false);
  const areas: string[] = [];
  const header: string[] = [];
  const cc = q.location.countryCode?.toUpperCase();
  // A state is pinned to its country by its ISO 3166-2 code ("US-AL"), so the whole-country area is not
  // intersected: for large countries that intersection is what makes public Overpass servers time out (502).
  if (cc && !q.location.state) {
    header.push(`area["ISO3166-1"="${esc(cc)}"][admin_level=2]->.country;`);
    areas.push("(area.country)");
  }
  if (q.location.state) {
    header.push(`area["name"="${esc(q.location.state)}"]["boundary"="administrative"]${cc ? `["ISO3166-2"~"^${esc(cc)}-"]` : ""}->.state;`);
    areas.push("(area.state)");
  }
  if (q.location.city) {
    header.push(`area["name"="${esc(q.location.city)}"]["boundary"="administrative"]->.city;`);
    areas.push("(area.city)");
  }
  if (areas.length === 0) throw new SourceError("OpenStreetMap search needs at least a country or city", false);
  const area = areas.join("");
  const websiteKeys = q.requireWebsite ? ['["website"]', '["contact:website"]'] : [""];
  const lines: string[] = [];
  for (const w of websiteKeys) {
    for (const [k, v] of tags) lines.push(`  nwr["${esc(k)}"="${esc(v)}"]["name"]${w}${area};`);
    for (const term of nameTerms) lines.push(`  nwr["name"~"${esc(term.replace(/[.*+?^${}()|[\]\\]/g, ""))}",i]${w}${area};`);
  }
  return `[out:json][timeout:90];\n${header.join("\n")}\n(\n${lines.join("\n")}\n);\nout center tags ${limit};`;
}

function first(tags: Record<string, string>, ...keys: string[]): string | null {
  for (const k of keys) if (tags[k]?.trim()) return tags[k].split(";")[0].trim();
  return null;
}

export const overpassAdapter: DiscoverySourceAdapter<OverpassElement> = {
  id: "overpass",
  name: "OpenStreetMap (Overpass)",
  kind: "map",
  getSourceMetadata() {
    return {
      requiredEnv: [],
      rateLimit: `1 request per ${env.OVERPASS_MIN_INTERVAL_MS / 1000}s (public instance: ~10,000 queries/day per IP; heavy use needs your own instance)`,
      minIntervalMs: env.OVERPASS_MIN_INTERVAL_MS,
      attribution: "© OpenStreetMap contributors, ODbL 1.0",
      terms: "ODbL: attribute OpenStreetMap; share-alike applies to derived databases. Public Overpass is for light use; set OVERPASS_API_URL to a self-hosted or paid instance for regular jobs.",
      liveVerified: false,
      reliability: 0.75,
      role: "discovery",
    };
  },
  async validateAvailability() {
    if (overpassUrls().length === 0) return { available: false, reason: "OVERPASS_API_URL is empty" };
    return { available: true };
  },
  async search(query: DiscoveryQuery, _cursor: unknown, ctx: SourceContext) {
    const limit = Math.min(Math.max(query.limit, 1), 500);
    const ql = buildOverpassQuery(query, limit);
    const urls = overpassUrls();
    const elements = await cached("overpass", { ql }, 24 * 3600, async () => {
      // Try each configured server in turn; only a "busy"/server-side failure moves on.
      const errors: string[] = [];
      for (const url of urls) {
        try {
          return await runOverpass(url, ql, ctx);
        } catch (err) {
          const e = err instanceof SourceError ? err : new SourceError(`network error: ${(err as Error).message}`, true);
          if (!e.retryable) throw e;
          errors.push(`${hostLabel(url)}: ${e.message}`);
        }
      }
      throw new SourceError(
        `Overpass busy on ${urls.length} server(s) (${errors.join("; ").slice(0, 400)}); will retry with backoff`,
        true
      );
    });
    // Overpass has no paging: one response per query.
    return { records: elements, nextCursor: null };
  },
  normalize(el: OverpassElement, query: DiscoveryQuery): NormalizedBusiness | null {
    const tags = el.tags ?? {};
    const name = first(tags, "name", "brand", "operator");
    if (!name) return null;
    const street = [first(tags, "addr:housenumber"), first(tags, "addr:street")].filter(Boolean).join(" ");
    const social: Record<string, string> = {};
    for (const [k, net] of [["contact:facebook", "facebook"], ["contact:instagram", "instagram"], ["contact:linkedin", "linkedin"], ["contact:youtube", "youtube"]] as const) {
      const v = first(tags, k);
      if (v && /^https?:\/\//i.test(v)) social[net] = v;
    }
    const category =
      Object.entries(tags).find(([k]) => ["office", "craft", "shop", "amenity", "industrial", "healthcare", "tourism"].includes(k))?.join("=") ?? null;
    return {
      externalId: `osm:${el.type}/${el.id}`,
      sourceUrl: `https://www.openstreetmap.org/${el.type}/${el.id}`,
      companyName: name,
      website: first(tags, "website", "contact:website", "url"),
      email: first(tags, "email", "contact:email"),
      phone: first(tags, "phone", "contact:phone", "contact:mobile"),
      address: street || null,
      city: first(tags, "addr:city") ?? query.location.city ?? null,
      state: first(tags, "addr:state", "addr:province") ?? query.location.state ?? null,
      postalCode: first(tags, "addr:postcode"),
      countryCode: (first(tags, "addr:country") ?? query.location.countryCode ?? null)?.toUpperCase() ?? null,
      country: query.location.country ?? null,
      category,
      description: first(tags, "description"),
      social,
    };
  },
};
