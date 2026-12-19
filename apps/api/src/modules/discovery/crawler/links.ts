import type { CheerioAPI } from "cheerio";

export type PageKind = "home" | "contact" | "about" | "services" | "products" | "locations" | "team" | "legal" | "other";

const KIND_PATTERNS: { kind: PageKind; re: RegExp; priority: number }[] = [
  { kind: "contact", re: /contact|get-in-touch|reach-us|request-(a-)?quote|free-estimate/i, priority: 100 },
  { kind: "about", re: /about|who-we-are|our-story|company/i, priority: 80 },
  { kind: "services", re: /services?|what-we-do|solutions/i, priority: 60 },
  { kind: "products", re: /products?|shop-?all/i, priority: 55 },
  { kind: "locations", re: /locations?|service-areas?|areas-we-serve|offices?/i, priority: 50 },
  { kind: "team", re: /team|staff|leadership|our-people/i, priority: 40 },
  // Privacy/imprint pages often carry the only published contact email.
  { kind: "legal", re: /privacy|imprint|impressum|legal/i, priority: 15 },
];

// Paths that never hold business contact info, or that explode into
// near-infinite URL spaces (calendars, archives, carts, logins).
const SKIP_PATH_RE =
  /\/(wp-admin|wp-login|wp-json|login|signin|sign-in|register|cart|checkout|account|my-account|feed|rss|tag|tags|author|category|categories|search|calendar|events?\/\d|page\/\d+)(\/|$)|\/\d{4}\/\d{1,2}(\/|$)/i;
const SKIP_EXT_RE = /\.(pdf|jpe?g|png|gif|webp|svg|avif|mp4|mov|avi|mp3|wav|zip|rar|7z|gz|docx?|xlsx?|pptx?|csv|ics|xml|json|css|js|woff2?|ttf|eot|ico|exe|dmg)$/i;
const MAX_PATH_SEGMENTS = 5;

export function hostKey(host: string): string {
  return host.toLowerCase().replace(/^www\./, "");
}

/**
 * Normalizes a link for crawling: absolute http(s), same site as `base`,
 * no fragment and no query string (query variants are the main source of
 * duplicate and faceted-search URLs), trailing slash removed. Returns null
 * when the link shouldn't be crawled.
 */
export function normalizeCrawlUrl(href: string, base: string, siteHost: string): string | null {
  let u: URL;
  try {
    u = new URL(href.trim(), base);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  if (hostKey(u.hostname) !== hostKey(siteHost)) return null;
  if (SKIP_EXT_RE.test(u.pathname)) return null;
  if (SKIP_PATH_RE.test(u.pathname)) return null;
  if (u.pathname.split("/").filter(Boolean).length > MAX_PATH_SEGMENTS) return null;
  u.hash = "";
  u.search = "";
  let s = u.toString();
  if (s.endsWith("/") && u.pathname !== "/") s = s.slice(0, -1);
  return s;
}

/** Classifies a page from its URL path and link text. */
export function classifyPage(url: string, anchorText = ""): { kind: PageKind; priority: number } {
  let path = "/";
  try {
    path = new URL(url).pathname;
  } catch {
    // keep "/"
  }
  if (path === "/" || path === "") return { kind: "home", priority: 1000 };
  const haystack = `${path} ${anchorText.toLowerCase().replace(/\s+/g, "-")}`;
  for (const k of KIND_PATTERNS) {
    if (k.re.test(haystack)) return { kind: k.kind, priority: k.priority };
  }
  return { kind: "other", priority: 10 };
}

export interface DiscoveredLink {
  url: string;
  kind: PageKind;
  priority: number;
}

/** Internal links on a page, deduped, with crawl priority. */
export function discoverLinks($: CheerioAPI, pageUrl: string, siteHost: string): DiscoveredLink[] {
  const out = new Map<string, DiscoveredLink>();
  $("a[href]").each((_, el) => {
    const rel = ($(el).attr("rel") ?? "").toLowerCase();
    if (rel.includes("nofollow")) return;
    const url = normalizeCrawlUrl($(el).attr("href") ?? "", pageUrl, siteHost);
    if (!url) return;
    const { kind, priority } = classifyPage(url, $(el).text());
    const prev = out.get(url);
    if (!prev || priority > prev.priority) out.set(url, { url, kind, priority });
  });
  return [...out.values()];
}

/** <loc> URLs from a sitemap (or the child sitemaps of a sitemap index). */
export function parseSitemapLocs(xml: string): { urls: string[]; childSitemaps: string[] } {
  const isIndex = /<sitemapindex[\s>]/i.test(xml);
  const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, "&"));
  return isIndex ? { urls: [], childSitemaps: locs } : { urls: locs, childSitemaps: [] };
}
