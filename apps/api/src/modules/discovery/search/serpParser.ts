import * as cheerio from "cheerio";
import type { AnyNode, Element } from "domhandler";
import { findPhoneNumbersInText } from "libphonenumber-js";

/**
 * Parses a Google Search results page captured from the user's own browser.
 *
 * Google's class names change often, so this relies on structural hooks that
 * have been stable for years: the organic result list (#rso / #search) whose
 * results are links wrapping a heading, the ad regions (#tads above results,
 * #tadsb / #bottomads below) whose ad units carry data-text-ad, and local
 * results carrying data-cid.
 *
 * Classification rules:
 * - Only units inside an ad region can be sponsored. Tracking or
 *   googleadservices URLs alone never make a result an ad.
 * - VERIFIED: Google's "Sponsored"/"Ad" label is inside the unit itself, or is
 *   a header of the region that belongs to no other unit.
 * - UNKNOWN: the unit is in an ad region but no label can be tied to it.
 */

export interface OrganicResult {
  position: number;
  title: string;
  url: string;
  displayUrl: string | null;
  snippet: string | null;
}

export type AdEvidenceStatus = "VERIFIED" | "UNKNOWN";

export interface SponsoredResult {
  position: number;
  status: AdEvidenceStatus;
  /** How the status was decided, including the exact label text when found. */
  verificationMethod: string;
  labelText: string | null;
  advertiserName: string | null;
  headline: string | null;
  description: string | null;
  displayUrl: string | null;
  landingPageUrl: string | null;
  region: "top" | "bottom";
  evidenceHtml: string;
}

export interface LocalResult {
  position: number;
  name: string;
  /** Only when the page shows a "Website" link for this place. */
  website: string | null;
  /** Only when a valid phone number is visible in the result. */
  phone: string | null;
  rating: number | null;
  reviewCount: number | null;
  cid: string | null;
  evidenceHtml: string;
}

export interface ParsedSerp {
  query: string | null;
  organic: OrganicResult[];
  sponsored: SponsoredResult[];
  local: LocalResult[];
  warnings: string[];
  /** Google served a CAPTCHA/"unusual traffic" page instead of results. */
  blocked: boolean;
}

const AD_REGION_SELECTOR = "#tads, #tadsb, #bottomads";
const SPONSORED_LABEL_RE = /^(sponsored|sponsored results?|ads?)(\s*[·•].*)?$/i;
const ORGANIC_HEADING = "h3, [role='heading'][aria-level='3']";
const MAX_EVIDENCE_HTML = 8_000;

// Query parameters that only track clicks/campaigns; removing them never changes the page.
const TRACKING_PARAM_RE = /^(utm_[a-z_]+|gclid|gclsrc|gbraid|wbraid|dclid|fbclid|msclkid|mc_cid|mc_eid|_ga|_gl|srsltid|yclid|igshid|ref_src)$/i;

function text(node: cheerio.Cheerio<AnyNode>): string {
  return node.text().replace(/\s+/g, " ").trim();
}

/** Removes known tracking parameters and the fragment; keeps everything else. */
export function stripTracking(url: string): string {
  try {
    const u = new URL(url);
    for (const key of [...u.searchParams.keys()]) {
      if (TRACKING_PARAM_RE.test(key)) u.searchParams.delete(key);
    }
    u.hash = "";
    return u.toString();
  } catch {
    return url;
  }
}

/** Resolves Google redirect links (/url?q=…, googleadservices …&adurl=…) to a clean target URL. */
export function resolveGoogleHref(href: string | undefined | null, base = "https://www.google.com/"): string | null {
  if (!href) return null;
  let u: URL;
  try {
    u = new URL(href, base);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if ((/(^|\.)google\.[a-z.]+$/.test(host) && u.pathname === "/url") || host.endsWith("googleadservices.com")) {
    const target = u.searchParams.get("q") ?? u.searchParams.get("url") ?? u.searchParams.get("adurl");
    return target && /^https?:\/\//i.test(target) ? stripTracking(target) : null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  if (/(^|\.)google\.[a-z.]+$/.test(host) || host.endsWith("gstatic.com") || host.endsWith("googleusercontent.com")) return null;
  return stripTracking(u.toString());
}

export function queryFromUrl(pageUrl: string): string | null {
  try {
    return new URL(pageUrl).searchParams.get("q");
  } catch {
    return null;
  }
}

/** Smallest ancestor of `anchor` that still holds exactly one result heading. */
function resultContainer($: cheerio.CheerioAPI, anchor: Element, heading = ORGANIC_HEADING): cheerio.Cheerio<Element> {
  let current = $(anchor);
  for (let i = 0; i < 8; i++) {
    const parent = current.parent();
    if (!parent.length || parent.is("#rso, #search, body, " + AD_REGION_SELECTOR)) break;
    if (parent.find(heading).length > 1) break;
    current = parent as cheerio.Cheerio<Element>;
  }
  return current;
}

function parseOrganic($: cheerio.CheerioAPI): OrganicResult[] {
  const root = $("#rso").length ? $("#rso") : $("#search");
  const out: OrganicResult[] = [];
  const seen = new Set<string>();
  root.find("a[href]").each((_, a) => {
    const $a = $(a);
    if ($a.closest(AD_REGION_SELECTOR).length) return;
    if ($a.closest("[data-cid]").length) return; // local pack, parsed separately
    const heading = $a.find(ORGANIC_HEADING).first();
    if (!heading.length) return;
    const url = resolveGoogleHref($a.attr("href"));
    if (!url || seen.has(url)) return;
    seen.add(url);
    const title = text(heading);
    if (!title) return;
    const container = resultContainer($, a);
    const cite = text(container.find("cite").first()) || null;
    let snippet = text(container).replace(title, "");
    if (cite) snippet = snippet.replace(cite, "");
    snippet = snippet.trim().slice(0, 500);
    out.push({ position: out.length + 1, title, url, displayUrl: cite, snippet: snippet || null });
  });
  return out;
}

/** Leaf elements whose whole text is a Sponsored/Ad label. */
function labelLeaves($: cheerio.CheerioAPI, scope: cheerio.Cheerio<Element>): Element[] {
  return scope
    .find("span, div")
    .toArray()
    .filter((el) => $(el).children().length === 0 && SPONSORED_LABEL_RE.test(text($(el))));
}

function adUnits($: cheerio.CheerioAPI, region: cheerio.Cheerio<Element>): Element[] {
  const marked = region.find("[data-text-ad]").toArray();
  if (marked.length) return marked;
  // Fallback: one unit per link that wraps a heading.
  return region
    .find("a[href]")
    .filter((_, a) => $(a).find("[role='heading'], h3").length > 0)
    .toArray()
    .map((a) => resultContainer($, a, "[role='heading'], h3").get(0)!)
    .filter(Boolean);
}

function parseSponsored($: cheerio.CheerioAPI): SponsoredResult[] {
  const out: SponsoredResult[] = [];
  $(AD_REGION_SELECTOR).each((_, regionEl) => {
    const region = $(regionEl) as cheerio.Cheerio<Element>;
    const regionName: "top" | "bottom" = region.is("#tads") ? "top" : "bottom";
    const units = adUnits($, region);
    // A region-level header label is one that is not inside any ad unit.
    const headerLabel = labelLeaves($, region).find((el) => !units.some((u) => u === el || $(u).find(el).length > 0));

    for (const unit of units) {
      const $u = $(unit) as cheerio.Cheerio<Element>;
      const ownLabel = labelLeaves($, $u)[0];
      let status: AdEvidenceStatus = "UNKNOWN";
      let verificationMethod = "serp_ad_container_without_label";
      let labelText: string | null = null;
      if (ownLabel) {
        status = "VERIFIED";
        labelText = text($(ownLabel));
        verificationMethod = "serp_ad_unit_label";
      } else if (headerLabel) {
        status = "VERIFIED";
        labelText = text($(headerLabel));
        verificationMethod = "serp_ad_region_header_label";
      }

      const link = $u.find("a[href]").filter((_, a) => $(a).find("[role='heading'], h3").length > 0).first();
      const anyLink = link.length ? link : $u.find("a[href]").first();
      // data-pcu lists the final landing URL(s) when the href is a click-tracking link.
      const pcu = anyLink.attr("data-pcu")?.split(",")[0];
      const landingPageUrl = resolveGoogleHref(pcu) ?? resolveGoogleHref(anyLink.attr("href"));
      const headline = text($u.find("[role='heading'], h3").first()) || null;
      const displayUrl =
        text($u.find("cite").first()) ||
        $u
          .find("span")
          .toArray()
          .map((s) => text($(s)))
          .find((t) => /^(https?:\/\/)?(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(\s*›.*)?$/i.test(t)) ||
        null;
      const skip = new Set([headline, displayUrl].filter(Boolean));
      const leafTexts = $u
        .find("span, div")
        .toArray()
        .filter((el) => $(el).children().length === 0)
        .map((el) => text($(el)))
        .filter((t) => t && !skip.has(t) && !SPONSORED_LABEL_RE.test(t));
      const advertiserName =
        leafTexts.find((t) => t.length >= 2 && t.length <= 60 && !/[›/]|https?:|www\./i.test(t) && !/^[\d.,]+$/.test(t)) ?? null;
      const description = leafTexts.filter((t) => t.length > 60).sort((a, b) => b.length - a.length)[0] ?? null;
      const labelNote = labelText ? `:${labelText}` : "";
      out.push({
        position: out.length + 1,
        status,
        verificationMethod: `${verificationMethod}${labelNote}`,
        labelText,
        advertiserName,
        headline,
        description,
        displayUrl,
        landingPageUrl,
        region: regionName,
        evidenceHtml: ($.html(unit) ?? "").slice(0, MAX_EVIDENCE_HTML),
      });
    }
  });
  return out;
}

/**
 * Local ("map pack") results: one per element carrying Google's data-cid
 * place id. Only fields visible in the captured markup are returned —
 * website only from an explicit "Website" link, phone only when a valid
 * number is printed. Markup for this block varies more than organic results;
 * see docs/CRAWLER_OPERATIONS.md for validation status.
 */
function parseLocal($: cheerio.CheerioAPI): LocalResult[] {
  const out: LocalResult[] = [];
  const seen = new Set<string>();
  // Outermost data-cid elements only (inner duplicates are common).
  const nodes = $("[data-cid]")
    .toArray()
    .filter((el) => $(el).parents("[data-cid]").length === 0 && $(el).closest(AD_REGION_SELECTOR).length === 0);
  for (const el of nodes) {
    const $el = $(el);
    const cid = $el.attr("data-cid") ?? null;
    if (cid && seen.has(cid)) continue;
    if (cid) seen.add(cid);
    const name = text($el.find("[role='heading']").first()) || text($el.find("span").first());
    if (!name || name.length > 120) continue;

    let website: string | null = null;
    $el.find("a[href]").each((_, a) => {
      if (website) return;
      const label = `${text($(a))} ${$(a).attr("aria-label") ?? ""}`;
      if (/website/i.test(label)) website = resolveGoogleHref($(a).attr("href"));
    });

    // Join text nodes with spaces: adjacent spans ("Roofing" + "4.8") would
    // otherwise run together and hide ratings and phone numbers.
    const parts: string[] = [];
    $el
      .find("*")
      .addBack()
      .contents()
      .each((_, n) => {
        if (n.type === "text") parts.push($(n).text());
      });
    const body = parts.join(" ").replace(/\s+/g, " ").trim();
    const phoneMatch = findPhoneNumbersInText(body, "US").find((m) => m.number.isValid());
    const ratingMatch = body.match(/\b([1-5](?:\.\d)?)\s*\(\s*([\d,.]+[kK]?)\s*\)/);
    let reviewCount: number | null = null;
    if (ratingMatch) {
      const raw = ratingMatch[2].replace(/,/g, "");
      reviewCount = /k$/i.test(raw) ? Math.round(parseFloat(raw) * 1000) : parseInt(raw, 10);
    }
    out.push({
      position: out.length + 1,
      name,
      website,
      phone: phoneMatch ? phoneMatch.number.number : null,
      rating: ratingMatch ? parseFloat(ratingMatch[1]) : null,
      reviewCount: Number.isFinite(reviewCount) ? reviewCount : null,
      cid,
      evidenceHtml: ($.html(el) ?? "").slice(0, MAX_EVIDENCE_HTML),
    });
  }
  return out;
}

export function parseGoogleSerp(html: string, pageUrl: string): ParsedSerp {
  const $ = cheerio.load(html);
  const warnings: string[] = [];
  const bodyText = text($("body"));
  const blocked =
    /\/sorry\//.test(pageUrl) || $("form#captcha-form, #recaptcha").length > 0 || /unusual traffic from your computer/i.test(bodyText);

  let host = "";
  try {
    host = new URL(pageUrl).hostname;
  } catch {
    warnings.push("page URL could not be parsed");
  }
  if (host && !/(^|\.)google\.[a-z.]+$/.test(host)) warnings.push(`not a Google page (${host})`);

  const query = queryFromUrl(pageUrl) ?? ($("input[name='q'], textarea[name='q']").first().attr("value") || $("textarea[name='q']").first().text() || null);
  if (blocked) return { query, organic: [], sponsored: [], local: [], warnings: [...warnings, "Google showed a CAPTCHA page"], blocked };

  const organic = parseOrganic($);
  const sponsored = parseSponsored($);
  const local = parseLocal($);
  if (organic.length === 0 && sponsored.length === 0 && local.length === 0) {
    warnings.push("no results found on the page — Google's layout may have changed");
  }
  const unknownAds = sponsored.filter((s) => s.status === "UNKNOWN").length;
  if (unknownAds > 0) warnings.push(`${unknownAds} ad unit(s) had no Sponsored label tied to them and are marked UNKNOWN`);
  return { query, organic, sponsored, local, warnings, blocked };
}
