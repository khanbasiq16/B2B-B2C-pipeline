import * as cheerio from "cheerio";
import { normalizeDomain } from "../../../lib/cleaning";
import { extractEmails, pickPrimaryEmail, type EmailExtractionMethod } from "../extraction/emails";
import type { CountryCode } from "libphonenumber-js";
import { extractPhones, normalizePhone } from "../extraction/phones";
import { extractSocialProfiles, type SocialProfiles } from "../extraction/social";
import { whatsappFromLink } from "../../whatsapp/phone";
import { extractMetadata, jsonLdTypes, type StructuredBusiness } from "../extraction/metadata";
import { postalAddressesIn } from "../../leadDatabase/classification/country";
import { fetchPage, type FetchResult } from "./fetcher";
import { assertUrlAllowed } from "../../../lib/safeFetch";
import { visibleText } from "../extraction/visibleText";
import { classifyPage, discoverLinks, hostKey, normalizeCrawlUrl, parseSitemapLocs, type PageKind } from "./links";
import { isAllowed, policyFromResponse, type RobotsPolicy } from "./robots";

export interface CrawlConfig {
  userAgent: string;
  maxDepth: number;
  maxPages: number;
  timeoutMs: number;
  maxHtmlBytes: number;
  delayMs: number;
  browserFallback: boolean;
  /** Default region for phone numbers without "+". Omitted → "US" (campaign crawler); null → never assume one. */
  defaultCountry?: CountryCode | null;
  /** Probe common contact/about paths when the site links none (default true). */
  probeCommonPaths?: boolean;
  /**
   * Waits for a request slot shared by every site on the same hosting platform.
   * Platforms such as Shopify rate-limit per client IP across all their stores,
   * so per-domain delays alone still trigger HTTP 429.
   */
  platformGate?: (platform: string) => Promise<void>;
}

/** Hosting platforms that throttle per client IP across all their sites, with the minimum gap we keep. */
export const SHARED_RATE_LIMIT_PLATFORMS: Record<string, { detect: RegExp; minDelayMs: number }> = {
  shopify: { detect: /shopify/i, minDelayMs: 3_000 },
};

export function detectPlatform(robotsBody: string | null | undefined): string | null {
  if (!robotsBody) return null;
  for (const [name, p] of Object.entries(SHARED_RATE_LIMIT_PLATFORMS)) if (p.detect.test(robotsBody.slice(0, 2_000))) return name;
  return null;
}

/** Injected I/O so the crawler can be tested without the network. */
export interface CrawlIO {
  fetch: (url: string, htmlOnly: boolean) => Promise<FetchResult>;
  render: (url: string) => Promise<string | null>;
  sleep: (ms: number) => Promise<void>;
}

export interface CrawledPage {
  url: string;
  status: number | null;
  kind: PageKind;
  rendered: boolean;
  error?: string;
}

export interface CrawlResult {
  status: "COMPLETED" | "BLOCKED_BY_ROBOTS" | "FAILED";
  error?: string;
  finalUrl: string;
  domain: string | null;
  pages: CrawledPage[];
  emails: { email: string; method: EmailExtractionMethod; sourcePage: string; pageTitle?: string | null }[];
  phones: { e164: string; original: string; method: string; sourcePage: string; country?: string | null; callingCode?: string }[];
  /** Canonical URLs declared by fetched pages (same site only). */
  canonicalUrls: string[];
  industryHints: string[];
  social: SocialProfiles;
  contactPageUrl: string | null;
  aboutPageUrl: string | null;
  primaryEmail: string | null;
  primaryPhone: string | null;
  businessName: string | null;
  description: string | null;
  address: StructuredBusiness["address"] | null;
  title: string | null;
  /** Visible text of the home/about/product pages (capped), for relevance scoring. */
  textSample: string;
  /** Links to other sites found on crawled pages (capped), for link-graph discovery. */
  externalLinks: { url: string; text: string; sourcePage: string }[];
  /** WhatsApp numbers the site itself links to (wa.me / api.whatsapp.com click-to-chat). */
  whatsapp: { e164: string; href: string; sourcePage: string }[];
  /** Countries of every schema.org PostalAddress found (multi-location companies list several). */
  structuredCountries?: string[];
  /** Postal addresses written in page text (all pages, contact page included), with their country. */
  postalAddresses?: { country: string; text: string; sourcePage: string }[];
  /** Every JSON-LD @type seen (Hotel, GovernmentOrganization, RoofingContractor, …). */
  schemaTypes?: string[];
}

const MAX_TEXT_SAMPLE = 20_000;
const MAX_EXTERNAL_LINKS = 60;

// Pages whose visible text is shorter than this are treated as JS shells.
const MIN_TEXT_FOR_NO_RENDER = 300;
const MAX_CRAWL_DELAY_MS = 10_000;

export const FETCH_RETRIES = 2;

/**
 * Network errors and 5xx/429 are retried with exponential backoff
 * (0.75 s, 1.5 s). Blocked URLs, 4xx and non-HTML are never retried.
 */
export async function fetchWithRetry(fetchOnce: () => Promise<FetchResult>, sleep: (ms: number) => Promise<void>): Promise<FetchResult> {
  let res = await fetchOnce();
  for (let attempt = 0; attempt < FETCH_RETRIES; attempt++) {
    const retryable = (res.status === null && !res.error?.startsWith("blocked:")) || (res.status !== null && (res.status >= 500 || res.status === 429));
    if (!retryable) return res;
    await sleep(750 * 2 ** attempt);
    res = await fetchOnce();
  }
  return res;
}

export function defaultIO(cfg: CrawlConfig): CrawlIO {
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  return {
    fetch: (url, htmlOnly) =>
      fetchWithRetry(() => fetchPage(url, { userAgent: cfg.userAgent, timeoutMs: cfg.timeoutMs, maxBytes: cfg.maxHtmlBytes, htmlOnly }), sleep),
    render: async (url) => {
      const { renderPage } = await import("./browser");
      return renderPage(url, cfg.userAgent, cfg.timeoutMs);
    },
    sleep,
  };
}

/** Probed only when the homepage links no page of that kind; the fallback is tried only if the first probe 404s. */
const COMMON_PATHS: { path: string; kind: PageKind; priority: number; fallback: string }[] = [
  { path: "/contact", kind: "contact", priority: 90, fallback: "/contact-us" },
  { path: "/about", kind: "about", priority: 70, fallback: "/about-us" },
];

function cleanBusinessName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const first = raw.split(/\s[|–—•·:]\s|\s-\s/)[0].trim();
  return first.length >= 2 && first.length <= 120 ? first : null;
}

/**
 * Crawls one business website: robots.txt → homepage → prioritized internal
 * pages (contact, about, services, …) up to maxPages / maxDepth, extracting
 * public contact details with the page each fact came from.
 */
export async function crawlWebsite(startUrl: string, cfg: CrawlConfig, io: CrawlIO = defaultIO(cfg)): Promise<CrawlResult> {
  const result: CrawlResult = {
    status: "COMPLETED",
    finalUrl: startUrl,
    domain: normalizeDomain(startUrl),
    pages: [],
    emails: [],
    phones: [],
    social: {},
    contactPageUrl: null,
    aboutPageUrl: null,
    canonicalUrls: [],
    industryHints: [],
    primaryEmail: null,
    primaryPhone: null,
    businessName: null,
    description: null,
    address: null,
    title: null,
    textSample: "",
    externalLinks: [],
    whatsapp: [],
    structuredCountries: [],
    postalAddresses: [],
    schemaTypes: [],
  };

  let start: URL;
  try {
    start = new URL(/^https?:\/\//i.test(startUrl) ? startUrl : `https://${startUrl}`);
  } catch {
    return { ...result, status: "FAILED", error: "invalid URL" };
  }
  try {
    assertUrlAllowed(start);
  } catch (err) {
    return { ...result, status: "FAILED", error: `blocked: ${(err as Error).message}` };
  }

  // robots.txt for the starting host.
  const robotsRes = await io.fetch(`${start.origin}/robots.txt`, false);
  const policy: RobotsPolicy = policyFromResponse(robotsRes.status, robotsRes.body, cfg.userAgent);
  const platform = detectPlatform(robotsRes.body);
  const delay = Math.min(
    MAX_CRAWL_DELAY_MS,
    Math.max(cfg.delayMs, (policy.crawlDelaySeconds ?? 0) * 1000, platform ? SHARED_RATE_LIMIT_PLATFORMS[platform].minDelayMs : 0)
  );
  if (!isAllowed(policy, start.toString())) {
    return {
      ...result,
      status: "BLOCKED_BY_ROBOTS",
      error: robotsRes.status === null || (robotsRes.status ?? 0) >= 500 ? "robots.txt unreachable; treated as disallow" : "homepage disallowed by robots.txt",
    };
  }

  const phoneCountry: CountryCode | null = cfg.defaultCountry === undefined ? "US" : cfg.defaultCountry;
  let siteHost = start.hostname;
  const visited = new Set<string>();
  const queued = new Map<string, { url: string; depth: number; priority: number; kind: PageKind; fallback?: string }>();
  const startNorm = normalizeCrawlUrl(start.toString(), start.toString(), siteHost) ?? start.toString();
  queued.set(startNorm, { url: startNorm, depth: 0, priority: 1000, kind: "home" });

  const emailMap = new Map<string, CrawlResult["emails"][number]>();
  const phoneMap = new Map<string, CrawlResult["phones"][number]>();
  const structured: StructuredBusiness[] = [];
  let homeMeta: ReturnType<typeof extractMetadata> | null = null;
  let sitemapChecked = false;
  // On a rate-limited platform the robots.txt request counts: wait before the homepage too.
  let first = !platform;

  while (queued.size > 0 && result.pages.length < cfg.maxPages) {
    const next = [...queued.values()].sort((a, b) => b.priority - a.priority || a.depth - b.depth)[0];
    queued.delete(next.url);
    if (visited.has(next.url)) continue;
    visited.add(next.url);
    if (!isAllowed(policy, next.url)) {
      result.pages.push({ url: next.url, status: null, kind: next.kind, rendered: false, error: "disallowed by robots.txt" });
      continue;
    }

    if (!first) await io.sleep(delay);
    first = false;
    if (platform && cfg.platformGate) await cfg.platformGate(platform);

    const res = await io.fetch(next.url, true);
    const page: CrawledPage = { url: res.url, status: res.status, kind: next.kind, rendered: false };
    if (res.error) page.error = res.error;
    result.pages.push(page);

    // A redirect to another site (e.g. a parked domain) ends the crawl there.
    let finalHost: string;
    try {
      finalHost = new URL(res.url).hostname;
    } catch {
      finalHost = siteHost;
    }
    if (next.depth === 0) {
      if (hostKey(finalHost) !== hostKey(siteHost)) {
        siteHost = finalHost;
        result.domain = normalizeDomain(res.url);
      }
      result.finalUrl = res.url;
    } else if (hostKey(finalHost) !== hostKey(siteHost)) {
      page.error = "redirected off-site";
      continue;
    }

    let html = res.body;
    if (next.depth === 0 && (!html || res.status === null || res.status >= 400)) {
      return { ...result, status: "FAILED", error: res.error ?? `homepage returned HTTP ${res.status}` };
    }
    if (res.status === 404 && next.fallback) {
      const fb = normalizeCrawlUrl(next.fallback, res.url, siteHost);
      if (fb && !visited.has(fb) && !queued.has(fb)) queued.set(fb, { url: fb, depth: next.depth, priority: next.priority - 1, kind: next.kind });
    }
    if (!html || (res.status ?? 0) >= 400) continue;

    let $ = cheerio.load(html);
    if (next.depth === 0 && cfg.browserFallback) {
      const textLen = $("body").text().replace(/\s+/g, " ").trim().length;
      if (textLen < MIN_TEXT_FOR_NO_RENDER) {
        const rendered = await io.render(res.url);
        if (rendered) {
          html = rendered;
          $ = cheerio.load(rendered);
          page.rendered = true;
        }
      }
    }

    const pageTitle = $("title").first().text().replace(/\s+/g, " ").trim().slice(0, 200) || null;
    for (const e of extractEmails($)) {
      if (!emailMap.has(e.email)) emailMap.set(e.email, { ...e, sourcePage: res.url, pageTitle });
    }
    // Country evidence from every page, the contact page included (that is where addresses usually are).
    const pageText = visibleText($);
    for (const a of postalAddressesIn(pageText, 5)) {
      if (result.postalAddresses!.length < 10 && !result.postalAddresses!.some((p) => p.text === a.text)) result.postalAddresses!.push({ ...a, sourcePage: res.url });
    }
    for (const t of jsonLdTypes($)) if (!result.schemaTypes!.includes(t) && result.schemaTypes!.length < 30) result.schemaTypes!.push(t);
    // <link rel=canonical>: treat the canonical URL as already visited.
    const canonicalHref = $("link[rel='canonical']").attr("href");
    if (canonicalHref) {
      const canon = normalizeCrawlUrl(canonicalHref, res.url, siteHost);
      if (canon && canon !== next.url) {
        visited.add(canon);
        queued.delete(canon);
        if (!result.canonicalUrls.includes(canon)) result.canonicalUrls.push(canon);
      }
    }

    for (const p of extractPhones($, phoneCountry)) {
      if (!phoneMap.has(p.e164)) phoneMap.set(p.e164, { ...p, sourcePage: res.url });
    }
    $("a[href]").each((_i, el) => {
      const href = $(el).attr("href");
      const e164 = whatsappFromLink(href);
      if (e164 && result.whatsapp.length < 5 && !result.whatsapp.some((w) => w.e164 === e164)) result.whatsapp.push({ e164, href: href!, sourcePage: res.url });
    });
    const social = extractSocialProfiles($, res.url);
    for (const [k, v] of Object.entries(social)) {
      if (!result.social[k as keyof SocialProfiles]) result.social[k as keyof SocialProfiles] = v;
    }
    const meta = extractMetadata($);
    if (next.depth === 0) homeMeta = meta;
    structured.push(...meta.structured);
    if (result.textSample.length < MAX_TEXT_SAMPLE && next.kind !== "contact" && next.kind !== "legal") {
      const text = [meta.title, meta.metaDescription, pageText].filter(Boolean).join(" \n ");
      result.textSample = `${result.textSample}${result.textSample ? " \n " : ""}${text}`.slice(0, MAX_TEXT_SAMPLE);
    }
    collectExternalLinks($, res.url, siteHost, result.externalLinks);
    if (next.kind === "contact" && !result.contactPageUrl) result.contactPageUrl = res.url;
    if (next.kind === "about" && !result.aboutPageUrl) result.aboutPageUrl = res.url;

    if (next.depth < cfg.maxDepth) {
      const links = discoverLinks($, res.url, siteHost);
      for (const link of links) {
        if (visited.has(link.url) || queued.has(link.url)) continue;
        queued.set(link.url, { url: link.url, depth: next.depth + 1, priority: link.priority - next.depth, kind: link.kind });
      }
      // No contact/about link found on the homepage: probe the usual paths.
      if (next.depth === 0 && cfg.probeCommonPaths !== false) {
        const kinds = new Set(links.map((l) => l.kind));
        for (const c of COMMON_PATHS) {
          if (kinds.has(c.kind)) continue;
          const url = normalizeCrawlUrl(c.path, res.url, siteHost);
          if (!url || visited.has(url) || queued.has(url)) continue;
          queued.set(url, { url, depth: 1, priority: c.priority, kind: c.kind, fallback: c.fallback });
        }
      }
      // Few internal links (JS menus, one-page sites): fall back to the sitemap.
      if (next.depth === 0 && links.length < 3 && !sitemapChecked) {
        sitemapChecked = true;
        for (const loc of await readSitemap(io, policy, start.origin)) {
          const url = normalizeCrawlUrl(loc, res.url, siteHost);
          if (!url || visited.has(url) || queued.has(url)) continue;
          const { kind, priority } = classifyPage(url);
          queued.set(url, { url, depth: 1, priority, kind });
        }
      }
    }
  }

  // Structured data contributes contacts too, attributed to the homepage.
  for (const s of structured) {
    if (s.email && !emailMap.has(s.email.toLowerCase())) {
      const email = s.email.toLowerCase();
      if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) emailMap.set(email, { email, method: "jsonld", sourcePage: result.finalUrl });
    }
    const tel = normalizePhone(s.telephone, phoneCountry);
    if (tel && !phoneMap.has(tel)) phoneMap.set(tel, { e164: tel, original: s.telephone!, method: "jsonld", sourcePage: result.finalUrl });
  }

  result.emails = [...emailMap.values()];
  result.phones = [...phoneMap.values()];
  result.primaryEmail = pickPrimaryEmail(result.emails.map((e) => e.email), result.domain);
  const telFirst = result.phones.find((p) => p.method === "tel") ?? result.phones.find((p) => p.method === "jsonld") ?? result.phones[0];
  result.primaryPhone = telFirst?.e164 ?? null;
  const named = structured.find((s) => s.name);
  result.businessName = cleanBusinessName(named?.name) ?? cleanBusinessName(homeMeta?.siteName) ?? null;
  result.title = homeMeta?.title ?? null;
  result.description = homeMeta?.metaDescription ?? null;
  result.address = structured.find((s) => s.address)?.address ?? null;
  result.structuredCountries = [...new Set(structured.map((s) => s.address?.country).filter((c): c is string => Boolean(c)))];
  result.industryHints = [...new Set(structured.flatMap((s) => s.types).filter((t) => !/^(Organization|LocalBusiness|Corporation|WebSite|WebPage)$/.test(t)))];
  return result;
}

/** Off-site http(s) links with their anchor text; same-site and social links are left out. */
export function collectExternalLinks($: cheerio.CheerioAPI, pageUrl: string, siteHost: string, out: CrawlResult["externalLinks"]) {
  $("a[href]").each((_, el) => {
    if (out.length >= MAX_EXTERNAL_LINKS) return false;
    let u: URL;
    try {
      u = new URL($(el).attr("href")!, pageUrl);
    } catch {
      return;
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") return;
    if (hostKey(u.hostname) === hostKey(siteHost)) return;
    const origin = u.origin;
    if (out.some((l) => l.url === origin)) return;
    const text = $(el).text().replace(/\s+/g, " ").trim().slice(0, 120);
    out.push({ url: origin, text, sourcePage: pageUrl });
  });
}

async function readSitemap(io: CrawlIO, policy: RobotsPolicy, origin: string): Promise<string[]> {
  const candidates = policy.sitemaps.length > 0 ? policy.sitemaps.slice(0, 2) : [`${origin}/sitemap.xml`];
  const urls: string[] = [];
  for (const sm of candidates) {
    const res = await io.fetch(sm, false);
    if (!res.body || (res.status ?? 0) >= 400) continue;
    const parsed = parseSitemapLocs(res.body);
    urls.push(...parsed.urls);
    // Follow one level of sitemap index, first child only, to stay bounded.
    if (parsed.childSitemaps[0]) {
      const child = await io.fetch(parsed.childSitemaps[0], false);
      if (child.body && (child.status ?? 0) < 400) urls.push(...parseSitemapLocs(child.body).urls);
    }
    if (urls.length > 0) break;
  }
  return urls.slice(0, 500);
}
