import * as cheerio from "cheerio";
import { z } from "zod";
import { env } from "../../../lib/env";
import { isAllowed, policyFromResponse } from "../../discovery/crawler/robots";
import { resolveGoogleHref, stripTracking } from "../../discovery/search/serpParser";
import { visibleText } from "../../discovery/extraction/visibleText";
import { SourceError, type DiscoveryQuery, type DiscoverySourceAdapter, type NormalizedBusiness, type SourceContext } from "./types";
import { locationLabel } from "./queryBuilder";

/**
 * Configurable business-directory adapter. Every directory has its own
 * configuration (URL template + CSS selectors) stored in
 * discovery_sources.config; nothing assumes a shared HTML structure.
 * robots.txt is honoured and a per-directory delay applies. Before enabling
 * a directory, check that its terms allow this use.
 */

const field = z.object({ selector: z.string().min(1), attr: z.string().optional() });

export const directoryConfigSchema = z.object({
  /** e.g. https://dir.example/search?what={query}&where={location}&page={page} */
  listUrl: z.string().url(),
  itemSelector: z.string().min(1),
  fields: z.object({
    name: field,
    website: field.optional(),
    phone: field.optional(),
    email: field.optional(),
    address: field.optional(),
    city: field.optional(),
    category: field.optional(),
    detailUrl: field.optional(),
  }),
  startPage: z.number().int().min(0).default(1),
  maxPages: z.number().int().min(1).max(20).default(3),
  /** Query-string parameter holding the real target when website links go through a redirect. */
  redirectParam: z.string().optional(),
  minIntervalMs: z.number().int().min(1000).default(3000),
  reliability: z.number().min(0).max(1).default(0.65),
  termsNote: z.string().optional(),
});
export type DirectoryConfig = z.infer<typeof directoryConfigSchema>;

export interface DirectoryRecord {
  name: string;
  website: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  category: string | null;
  detailUrl: string | null;
  pageUrl: string;
}

function read($: cheerio.CheerioAPI, scope: cheerio.Cheerio<any>, f: { selector: string; attr?: string } | undefined, base: string): string | null {
  if (!f) return null;
  const el = scope.find(f.selector).first();
  if (!el.length) return null;
  const raw = f.attr ? el.attr(f.attr) : visibleText($, el);
  if (!raw?.trim()) return null;
  if (f.attr === "href" || f.attr === "src") {
    try {
      return new URL(raw.trim(), base).toString();
    } catch {
      return null;
    }
  }
  return raw.replace(/\s+/g, " ").trim();
}

/** Parses one directory listing page. Exported for tests. */
export function parseDirectoryPage(html: string, pageUrl: string, cfg: DirectoryConfig): DirectoryRecord[] {
  const $ = cheerio.load(html);
  const out: DirectoryRecord[] = [];
  $(cfg.itemSelector).each((_, el) => {
    const scope = $(el);
    const name = read($, scope, cfg.fields.name, pageUrl);
    if (!name) return;
    let website = read($, scope, cfg.fields.website, pageUrl);
    if (website && cfg.redirectParam) {
      try {
        const target = new URL(website).searchParams.get(cfg.redirectParam);
        if (target && /^https?:\/\//i.test(target)) website = target;
      } catch {
        // keep as is
      }
    }
    if (website) website = resolveGoogleHref(website) ?? stripTracking(website);
    const email = read($, scope, cfg.fields.email, pageUrl)?.replace(/^mailto:/i, "") ?? null;
    out.push({
      name,
      website,
      phone: read($, scope, cfg.fields.phone, pageUrl)?.replace(/^tel:/i, "") ?? null,
      email,
      address: read($, scope, cfg.fields.address, pageUrl),
      city: read($, scope, cfg.fields.city, pageUrl),
      category: read($, scope, cfg.fields.category, pageUrl),
      detailUrl: read($, scope, cfg.fields.detailUrl, pageUrl),
      pageUrl,
    });
  });
  return out;
}

export function directoryListUrl(cfg: DirectoryConfig, q: DiscoveryQuery, page: number): string {
  const what = [q.category ?? q.industry, ...q.keywords].filter(Boolean)[0] ?? "";
  return cfg.listUrl
    .replace("{query}", encodeURIComponent(what))
    .replace("{location}", encodeURIComponent(locationLabel(q.location)))
    .replace("{city}", encodeURIComponent(q.location.city ?? ""))
    .replace("{country}", encodeURIComponent(q.location.countryCode ?? q.location.country ?? ""))
    .replace("{page}", String(page));
}

export function makeDirectoryAdapter(id: string, name: string, rawConfig: unknown): DiscoverySourceAdapter<DirectoryRecord> {
  const parsed = directoryConfigSchema.safeParse(rawConfig);
  const cfg = parsed.success ? parsed.data : null;
  return {
    id,
    name,
    kind: "directory",
    getSourceMetadata() {
      return {
        requiredEnv: [],
        rateLimit: `1 request per ${(cfg?.minIntervalMs ?? 3000) / 1000}s, robots.txt honoured`,
        minIntervalMs: cfg?.minIntervalMs ?? 3000,
        terms: cfg?.termsNote ?? "Check the directory's terms of use before enabling it.",
        liveVerified: false,
        reliability: cfg?.reliability ?? 0.65,
        role: "discovery",
      };
    },
    async validateAvailability() {
      if (!cfg) return { available: false, reason: `invalid directory configuration: ${parsed.error?.issues[0]?.message ?? "unknown"}` };
      return { available: true };
    },
    async search(query: DiscoveryQuery, cursor: unknown, ctx: SourceContext) {
      if (!cfg) throw new SourceError("invalid directory configuration", false);
      const page = typeof cursor === "number" ? cursor : cfg.startPage;
      const url = directoryListUrl(cfg, query, page);
      const origin = new URL(url).origin;
      const robots = await ctx.fetch(`${origin}/robots.txt`).catch(() => null);
      const policy = policyFromResponse(robots?.status ?? null, robots ? await robots.text() : null, env.CRAWLER_USER_AGENT);
      if (!isAllowed(policy, url)) throw new SourceError(`robots.txt of ${origin} disallows ${new URL(url).pathname}`, false);
      const res = await ctx.fetch(url, { headers: { "User-Agent": ctx.userAgent, Accept: "text/html" } });
      if (res.status === 429 || res.status >= 500) throw new SourceError(`directory HTTP ${res.status}`, true);
      if (res.status !== 200) throw new SourceError(`directory HTTP ${res.status}`, false);
      const records = parseDirectoryPage(await res.text(), url, cfg);
      const lastPage = cfg.startPage + cfg.maxPages - 1;
      return { records, nextCursor: records.length > 0 && page < lastPage ? page + 1 : null };
    },
    normalize(r: DirectoryRecord, query: DiscoveryQuery): NormalizedBusiness | null {
      if (!r.name) return null;
      return {
        externalId: `${id}:${(r.website ?? r.detailUrl ?? `${r.name}|${r.address ?? ""}`).toLowerCase()}`,
        sourceUrl: r.detailUrl ?? r.pageUrl,
        companyName: r.name,
        website: r.website,
        email: r.email,
        phone: r.phone,
        address: r.address,
        city: r.city ?? query.location.city ?? null,
        state: query.location.state ?? null,
        country: query.location.country ?? null,
        countryCode: query.location.countryCode ?? null,
        category: r.category ?? query.category ?? query.industry ?? null,
      };
    },
  };
}
