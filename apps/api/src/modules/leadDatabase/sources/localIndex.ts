import { sql } from "drizzle-orm";
import { db } from "../../../db/client";
import { expandQueries } from "../keyword/queryExpansion";
import { SourceError, type DiscoveryQuery, type DiscoverySourceAdapter, type NormalizedBusiness } from "./types";

/**
 * Our own search index: Postgres full-text search over every business already
 * in the Lead Database (name, category, description and the text sampled from
 * its website by our crawler; migration 0018). It grows with every crawl, so
 * later jobs find businesses earlier jobs discovered for other keywords. No
 * network requests.
 */

export interface LocalIndexRecord {
  id: string;
  companyName: string;
  website: string | null;
  countryCode: string | null;
  rank: number;
}

const PAGE_SIZE = 100;
const MAX_PAGES = 5;

/** `leather & (jacket | apparel | garment)` style query from the job's terms. */
export function localTsQuery(q: DiscoveryQuery): string | null {
  const e = expandQueries({ keywords: q.keywords, category: q.category, industry: q.industry });
  const clean = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const groups: string[] = [];
  for (const p of e.products.slice(0, 3)) {
    const ws = p.split(/\s+/).map(clean).filter((w) => w.length > 1);
    if (ws.length === 0) continue;
    const head = ws[ws.length - 1];
    const alts = [head, ...e.related.map(clean)].filter(Boolean).map((w) => `${w}:*`);
    const rest = ws.slice(0, -1).map((w) => `${w}:*`);
    groups.push(`(${[...rest, `(${[...new Set(alts)].join(" | ")})`].join(" & ")})`);
  }
  return groups.length ? groups.join(" | ") : null;
}

export const localIndexAdapter: DiscoverySourceAdapter<LocalIndexRecord> = {
  id: "local_index",
  name: "Our index (businesses already crawled)",
  kind: "search",
  getSourceMetadata() {
    return {
      requiredEnv: [],
      rateLimit: "local database query",
      minIntervalMs: 0,
      terms: "Searches only data this system already collected.",
      liveVerified: true,
      reliability: 0.8,
      role: "discovery",
    };
  },
  async validateAvailability() {
    return { available: true };
  },
  async search(query: DiscoveryQuery, cursor: unknown) {
    const tsq = localTsQuery(query);
    if (!tsq) throw new SourceError("no keyword, category or industry to search for", false);
    const page = typeof cursor === "number" ? cursor : 0;
    const cc = query.location.countryCode?.toUpperCase() ?? null;
    const rows = await db.execute(sql`
      select id, company_name, website, country_code, ts_rank(search_vector, to_tsquery('english', ${tsq})) as rank
      from business_leads
      where search_vector @@ to_tsquery('english', ${tsq})
        and duplicate_of_id is null and website is not null
        and status not in ('REJECTED', 'DO_NOT_CONTACT')
        and (${cc}::text is null or country_code is null or country_code = ${cc} or phone_country = ${cc})
      order by rank desc, id
      limit ${PAGE_SIZE} offset ${page * PAGE_SIZE}`);
    const list = ((rows as unknown as { rows?: unknown[] }).rows ?? (rows as unknown as unknown[])) as Record<string, unknown>[];
    const records = list.map((r) => ({ id: String(r.id), companyName: String(r.company_name), website: (r.website as string) ?? null, countryCode: (r.country_code as string) ?? null, rank: Number(r.rank) }));
    return { records, nextCursor: records.length === PAGE_SIZE && page + 1 < MAX_PAGES ? page + 1 : null, label: `index search: ${tsq}` };
  },
  normalize(r: LocalIndexRecord): NormalizedBusiness | null {
    if (!r.website) return null;
    return { externalId: `local:${r.id}`, companyName: r.companyName, website: r.website, countryCode: r.countryCode };
  },
};
