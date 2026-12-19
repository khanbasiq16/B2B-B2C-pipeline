import * as cheerio from "cheerio";
import { chromium } from "playwright";
import { logger } from "../lib/logger";

const log = logger.child({ module: "websiteQualifier" });

const FETCH_TIMEOUT_MS = 10_000;
const MIN_TEXT_LENGTH_FOR_RENDER_FALLBACK = 300;

const CTA_PATTERNS = [
  /get\s+a\s+(free\s+)?quote/i,
  /request\s+a\s+quote/i,
  /free\s+estimate/i,
  /book\s+(now|online|an?\s+appointment)/i,
  /schedule\s+(a\s+)?(service|call|consultation)/i,
  /call\s+(us\s+)?now/i,
  /contact\s+us/i,
  /get\s+started/i,
];

const OUTDATED_MARKERS = [
  /<marquee/i,
  /<blink/i,
  /<font[\s>]/i,
  /powered\s+by\s+frontpage/i,
  /this\s+site\s+is\s+best\s+viewed/i,
  /under\s+construction/i,
];

export interface QualificationResult {
  opportunityScore: number; // 1-10
  issues: string[];
  qualified: boolean;
  discoveredContactPageUrl: string | null;
}

async function fetchWithTimeout(url: string): Promise<{ status: number; html: string; ms: number } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const start = Date.now();
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (compatible; LeadGenQualifierBot/1.0; +https://example.com/bot)",
      },
    });
    const html = await res.text();
    return { status: res.status, html, ms: Date.now() - start };
  } catch (err) {
    log.warn({ url, err: (err as Error).message }, "fetch failed");
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function renderWithPlaywright(url: string): Promise<string | null> {
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined,
    });
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: "networkidle", timeout: 15_000 });
    const html = await page.content();
    return html;
  } catch (err) {
    log.warn({ url, err: (err as Error).message }, "playwright render failed");
    return null;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

/**
 * Objective signals pulled off the page. These are facts, not judgements — the
 * AI scorer turns them into an opportunity score, and the heuristic scorer
 * below does the same thing offline when AI is unavailable.
 */
export interface PageFacts {
  url: string;
  httpStatus: number;
  isHttps: boolean;
  loadMs: number | null;
  title: string;
  metaDescription: string;
  h1Count: number;
  hasViewportTag: boolean;
  hasCallToAction: boolean;
  hasTelLink: boolean;
  hasMailtoLink: boolean;
  hasContactForm: boolean;
  hasStyling: boolean;
  outdatedMarkersFound: boolean;
  copyrightYear: number | null;
  visibleTextExcerpt: string;
}

export function extractPageFacts(
  url: string,
  status: number,
  html: string,
  responseMs: number | null
): PageFacts {
  const $ = cheerio.load(html);
  const bodyText = $("body").text().replace(/\s+/g, " ").trim();
  const rawLower = html.toLowerCase();

  let hasContactForm = false;
  $("form").each((_, el) => {
    const formHtml = $.html(el).toLowerCase();
    if (/type=["']?email/.test(formHtml) || /name=["']?(email|phone|message|contact)/.test(formHtml)) {
      hasContactForm = true;
    }
  });

  const yearMatch = bodyText.match(/(?:©|copyright)\s*(\d{4})/i);
  const copyrightYear = yearMatch ? parseInt(yearMatch[1], 10) : null;

  return {
    url,
    httpStatus: status,
    isHttps: url.startsWith("https://"),
    loadMs: responseMs,
    title: $("title").text().trim().slice(0, 200),
    metaDescription: ($('meta[name="description"]').attr("content") ?? "").trim().slice(0, 300),
    h1Count: $("h1").length,
    hasViewportTag: $('meta[name="viewport"]').length > 0,
    hasCallToAction: CTA_PATTERNS.some((re) => re.test(bodyText)),
    hasTelLink: $('a[href^="tel:"]').length > 0,
    hasMailtoLink: $('a[href^="mailto:"]').length > 0,
    hasContactForm,
    hasStyling: $("link[rel=stylesheet]").length > 0 || $("style").length > 0 || /class=/.test(html),
    outdatedMarkersFound: OUTDATED_MARKERS.some((re) => re.test(rawLower)),
    copyrightYear: Number.isNaN(copyrightYear) ? null : copyrightYear,
    // Enough context for the model to judge tone/content without shipping a
    // whole page of markup into the prompt.
    visibleTextExcerpt: bodyText.slice(0, 1500),
  };
}

/** Finds a contact/quote page link, used regardless of which scorer ran. */
export function findContactPageUrl(url: string, html: string): string | null {
  const $ = cheerio.load(html);
  let found: string | null = null;
  $("a[href]").each((_, el) => {
    if (found) return;
    const text = $(el).text().trim().toLowerCase();
    const href = $(el).attr("href") ?? "";
    if (/contact|get.?a.?quote|free.?estimate|request.?a.?quote/i.test(text) || /contact|quote|estimate/i.test(href)) {
      try {
        found = new URL(href, url).toString();
      } catch {
        /* ignore invalid href */
      }
    }
  });
  return found;
}

/** Offline scorer. Also the fallback whenever the AI scorer cannot run. */
export function analyzeHtml(
  url: string,
  status: number,
  html: string,
  responseMs: number | null
): QualificationResult {
  const issues: string[] = [];
  let score = 5;

  const isHttps = url.startsWith("https://");
  if (isHttps) score += 1;
  else issues.push("Site does not use HTTPS");

  if (status >= 400 || status === 0) {
    issues.push(`Website returned an error (HTTP ${status})`);
    return { opportunityScore: 2, issues, qualified: true, discoveredContactPageUrl: null };
  }

  const $ = cheerio.load(html);
  const bodyText = $("body").text().replace(/\s+/g, " ").trim();

  if (bodyText.length < 80) {
    issues.push("Page appears blank, broken, or parked");
    return { opportunityScore: 2, issues, qualified: true, discoveredContactPageUrl: null };
  }

  // Mobile responsiveness signal
  const hasViewport = $('meta[name="viewport"]').length > 0;
  if (hasViewport) score += 1;
  else issues.push("Poor mobile experience (no responsive viewport tag)");

  // Title / meta description
  const title = $("title").text().trim();
  const metaDesc = $('meta[name="description"]').attr("content")?.trim() ?? "";
  if (!title || title.length < 5) issues.push("Missing or weak page title");
  else score += 0.5;
  if (!metaDesc) issues.push("Missing meta description (weak SEO/content structure)");

  // Heading structure
  const h1Count = $("h1").length;
  if (h1Count === 0) issues.push("Poor content structure (no clear H1 heading)");
  else score += 0.5;

  // CTA detection (text or explicit tel:/mailto: links)
  const hasCtaText = CTA_PATTERNS.some((re) => re.test(bodyText));
  const hasTelLink = $('a[href^="tel:"]').length > 0;
  const hasMailtoLink = $('a[href^="mailto:"]').length > 0;
  if (hasCtaText || hasTelLink) {
    score += 1;
  } else {
    issues.push("No clear call-to-action");
  }
  if (!hasTelLink && !hasMailtoLink) {
    issues.push("No clickable phone/email contact link");
  }

  // Contact / quote form detection
  const forms = $("form");
  let hasContactForm = false;
  forms.each((_, el) => {
    const formHtml = $.html(el).toLowerCase();
    if (
      /type=["']?email/.test(formHtml) ||
      /name=["']?(email|phone|message|contact)/.test(formHtml)
    ) {
      hasContactForm = true;
    }
  });
  if (hasContactForm) score += 1.5;
  else issues.push("No online quote/contact form");

  // Outdated design markers
  const rawLower = html.toLowerCase();
  const outdatedHit = OUTDATED_MARKERS.some((re) => re.test(rawLower));
  const hasAnyStyling = $("link[rel=stylesheet]").length > 0 || $("style").length > 0 || /class=/.test(html);
  if (outdatedHit || !hasAnyStyling) {
    issues.push("Outdated homepage design");
    score -= 1.5;
  }

  // Copyright year staleness (best-effort signal, not fatal on its own)
  const yearMatch = bodyText.match(/(?:©|copyright)\s*(\d{4})/i);
  if (yearMatch) {
    const year = parseInt(yearMatch[1], 10);
    const currentYear = new Date().getFullYear();
    if (!Number.isNaN(year) && currentYear - year >= 5) {
      issues.push(`Footer copyright year looks stale (${year})`);
      score -= 0.5;
    }
  }

  // Page speed indicator (practical, not a real Lighthouse run)
  if (responseMs !== null) {
    if (responseMs > 4000) {
      issues.push("Slow page load time");
      score -= 1;
    } else if (responseMs < 1200) {
      score += 0.5;
    }
  }

  // Try to discover a contact/quote page link for contactPageUrl
  let discoveredContactPageUrl: string | null = null;
  $("a[href]").each((_, el) => {
    if (discoveredContactPageUrl) return;
    const text = $(el).text().trim().toLowerCase();
    const href = $(el).attr("href") ?? "";
    if (/contact|get.?a.?quote|free.?estimate|request.?a.?quote/i.test(text) || /contact|quote|estimate/i.test(href)) {
      try {
        discoveredContactPageUrl = new URL(href, url).toString();
      } catch {
        /* ignore invalid href */
      }
    }
  });

  const clamped = Math.max(1, Math.min(10, Math.round(score)));

  return {
    opportunityScore: clamped,
    issues,
    qualified: true,
    discoveredContactPageUrl,
  };
}

/**
 * Analyzes one company website. Fast heuristic HTTP+HTML scan by default;
 * falls back to a single Playwright render only when the plain fetch comes
 * back looking like an empty JS-shell page, keeping this cheap enough to
 * run at QUALIFY_CONCURRENCY across thousands of leads.
 */
export interface FetchedPage {
  url: string;
  status: number;
  html: string;
  ms: number | null;
}

/**
 * Retrieves the page. Kept separate from scoring because an AI model cannot
 * fetch a URL — whichever scorer runs, this step is identical.
 */
export async function fetchPageForAnalysis(rawUrl: string): Promise<FetchedPage | null> {
  const url = rawUrl.startsWith("http") ? rawUrl : `https://${rawUrl}`;

  const fetched = await fetchWithTimeout(url);
  if (!fetched) return null;

  const $ = cheerio.load(fetched.html);
  const textLen = $("body").text().replace(/\s+/g, " ").trim().length;

  if (textLen < MIN_TEXT_LENGTH_FOR_RENDER_FALLBACK && fetched.status < 400) {
    const rendered = await renderWithPlaywright(url);
    if (rendered) return { url, status: fetched.status, html: rendered, ms: fetched.ms };
  }

  return { url, status: fetched.status, html: fetched.html, ms: fetched.ms };
}

/** Result used when the site could not be retrieved at all. */
export const UNREACHABLE_RESULT: QualificationResult = {
  opportunityScore: 2,
  issues: ["Website is unreachable or timed out"],
  qualified: true,
  discoveredContactPageUrl: null,
};

export async function qualifyWebsite(rawUrl: string): Promise<QualificationResult> {
  const page = await fetchPageForAnalysis(rawUrl);
  if (!page) return UNREACHABLE_RESULT;
  return analyzeHtml(page.url, page.status, page.html, page.ms);
}
