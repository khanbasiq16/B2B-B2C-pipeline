import { isDirectoryDomain } from "../../discovery/search/directories";
import { B2B_TYPES, expandQueries, stem } from "./queryExpansion";

/**
 * Relevance of a business to what a job asked for, 0-100, with reasons.
 *
 *   keyword match   40  product terms/phrases in name, description and site text
 *   business type   20  manufacturer / wholesale / supplier … vocabulary (or general commerce)
 *   country         20  phone country, address, TLD and country mentions; contradicting evidence scores 0
 *   content type    10  a company site, not a blog, news, wiki or marketplace page
 *   contactability  10  public email, phone or contact page
 *
 * Pure functions; the caller supplies the text. Nothing is invented: missing
 * evidence scores low, it is never assumed.
 */

export interface RelevanceProfile {
  products: string[];
  terms: string[];
  related: string[];
  businessTypes: string[];
  countryCode: string | null;
  countryName: string | null;
}

export interface RelevanceInput {
  name?: string | null;
  domain?: string | null;
  description?: string | null;
  category?: string | null;
  text?: string | null;
  /** Country of the business's phone (E.164 region), if known. */
  phoneCountry?: string | null;
  /** Country code from the address/structured data/source record, if known. */
  countryCode?: string | null;
  hasEmail?: boolean;
  hasPhone?: boolean;
  hasContactPage?: boolean;
}

export interface RelevanceResult {
  score: number;
  reasons: string[];
  breakdown: { keyword: number; businessType: number; country: number; contentType: number; contact: number };
}

const TYPE_VOCAB: Record<string, string[]> = {
  manufacturer: ["manufactur", "factory", "factories", "production", "produce", "oem", "odm", "private label", "in-house", "made in", "workshop", "craft", "handmade", "sewing", "stitch", "tannery", "custom order", "bulk order", "moq"],
  supplier: ["supplier", "supply", "sourcing", "bulk", "moq", "minimum order", "wholesale", "b2b", "trade account", "quote"],
  wholesaler: ["wholesale", "bulk", "trade", "reseller", "retailers", "moq", "minimum order", "b2b"],
  distributor: ["distribut", "dealer", "reseller", "stockist", "wholesale"],
  exporter: ["export", "worldwide shipping", "international", "incoterm", "fob"],
  importer: ["import", "sourcing"],
  contractor: ["licensed", "insured", "free estimate", "estimate", "installation", "repair", "contractor"],
  agency: ["agency", "clients", "case stud", "services"],
  services: ["services", "service", "appointment", "book", "quote"],
  retailer: ["shop", "store", "cart", "checkout", "buy"],
  brand: ["collection", "shop", "store", "our story"],
};
const COMMERCE_WORDS = ["contact us", "about us", "our products", "products", "services", "shop", "quote", "order", "customers", "clients", "company"];
/** Strong signs of an article/blog page (shop pages also say "news" or "guide", so those words are not used). */
const NON_BUSINESS = /\b(posted (on|by)|leave a (comment|reply)|comments?\s*\(\d+\)|related posts|written by|min(ute)? read|filed under|share this (post|article))\b/gi;
const ORGANIZATION_NAME = /\b(non-?profit|not-for-profit|association|foundation|council|federation|society|institute)\b/i;
const ORGANIZATION_SELF = /\b(we are|is) an? (global |international |independent |registered )?(non-?profit|not-for-profit|charity|charitable organi[sz]ation|membership organi[sz]ation|multi-stakeholder (initiative|organi[sz]ation)|trade association|industry association)\b/i;
const NEWS_OR_REFERENCE_DOMAINS = /(news|times|post|herald|tribune|journal|magazine|blog|wiki|gazette|review)s?\./i;

const COUNTRY_TLD: Record<string, string> = { uk: "GB", ca: "CA", au: "AU", de: "DE", fr: "FR", it: "IT", es: "ES", nl: "NL", in: "IN", pk: "PK", cn: "CN", ae: "AE", nz: "NZ", ie: "IE", za: "ZA", tr: "TR", br: "BR", mx: "MX", jp: "JP", us: "US" };
const US_STATE_ZIP = /\b[A-Z][a-z]+,?\s(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\s\d{5}\b/g;
const COUNTRY_WORDS: Record<string, RegExp> = {
  US: /\b(usa|u\.s\.a\.?|united states|american[- ]made|made in (the )?usa|made in america)\b/i,
  GB: /\b(united kingdom|england|scotland|wales|british|london|manchester|birmingham|made in (the )?uk|made in britain|made in england)\b/i,
  IT: /\b(italy|italia|made in italy|milan|milano|florence|firenze)\b/i,
  FR: /\b(made in france|paris, france|france)\b/i,
  DE: /\b(germany|deutschland|made in germany)\b/i,
  CN: /\b(made in china|guangzhou|shenzhen|dongguan)\b/i,
  TR: /\b(turkey|türkiye|istanbul|made in turkey)\b/i,
  BD: /\b(bangladesh|dhaka|chittagong)\b/i,
  CA: /\b(canada|canadian|made in canada)\b/i,
  PK: /\b(pakistan|pakistani|sialkot|lahore|karachi|made in pakistan)\b/i,
  IN: /\b(india|made in india|mumbai|delhi|bengaluru|bangalore|chennai|pondicherry|puducherry|kolkata)\b/i,
  AU: /\b(australia|australian)\b/i,
  AE: /\b(uae|united arab emirates|dubai|abu dhabi)\b/i,
};

/** "leather jacket" plus singular/plural and trade forms ("leather apparel", "leather garment"). */
export function productPhrases(p: RelevanceProfile): string[] {
  const out = new Set<string>();
  for (const prod of p.products) {
    const ws = prod.split(" ");
    out.add(prod);
    out.add(ws.map(stem).join(" "));
    if (ws.length > 1) {
      const material = ws.slice(0, -1).join(" ");
      for (const r of p.related) out.add(`${material} ${r}`);
    }
  }
  return [...out].filter(Boolean);
}

export function relevanceProfile(job: { keywords: string[]; category: string | null; industry: string | null; locations: { countryCode?: string; country?: string }[] }): RelevanceProfile {
  const loc = job.locations.find((l) => l.countryCode) ?? job.locations[0];
  const e = expandQueries({ keywords: job.keywords, category: job.category, industry: job.industry, countryCode: loc?.countryCode, countryName: loc?.country });
  return { products: e.products, terms: e.terms, related: e.related, businessTypes: e.businessTypes, countryCode: loc?.countryCode?.toUpperCase() ?? null, countryName: loc?.country ?? null };
}

function tokens(s: string): string[] {
  return s.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, " ").split(/\s+/).filter(Boolean).map(stem);
}

/**
 * Occurrences of a phrase allowing up to two words in between and a plural
 * head: "leather jacket" matches "leather jackets", "leather motorcycle
 * jackets" and "leather biker jacket".
 */
export function countPhrase(haystack: string, phrase: string): number {
  const ws = phrase.toLowerCase().split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (ws.length === 0) return 0;
  const last = ws.length - 1;
  const body = ws.map((w, i) => (i === last ? `${w}(?:e?s)?` : w)).join("(?:[\\s-]+[\\p{L}\\p{N}'&-]+){0,2}?[\\s-]+");
  return Math.min(50, (haystack.match(new RegExp(`(?<![\\p{L}])${body}(?![\\p{L}])`, "giu")) ?? []).length);
}

function countIn(haystack: string, needle: string): number {
  if (!needle) return 0;
  let n = 0;
  let i = haystack.indexOf(needle);
  while (i !== -1 && n < 50) {
    n++;
    i = haystack.indexOf(needle, i + needle.length);
  }
  return n;
}

function tldCountry(domain: string | null | undefined): string | null {
  if (!domain) return null;
  const parts = domain.toLowerCase().split(".");
  const tld = parts[parts.length - 1];
  return COUNTRY_TLD[tld] ?? null;
}

export function scoreRelevance(p: RelevanceProfile, x: RelevanceInput): RelevanceResult {
  const reasons: string[] = [];
  const head = `${x.name ?? ""} ${x.domain ?? ""} ${x.category ?? ""} ${x.description ?? ""}`.toLowerCase();
  const body = (x.text ?? "").toLowerCase();
  const all = `${head} ${body}`;
  const raw = `${x.name ?? ""} ${x.description ?? ""} ${x.text ?? ""}`;
  const headTokens = new Set(tokens(head.replace(/[.-]/g, " ")));
  const bodyTokens = tokens(body);
  const bodyCounts = new Map<string, number>();
  for (const t of bodyTokens) bodyCounts.set(t, (bodyCounts.get(t) ?? 0) + 1);

  // Keyword (40): every product term seen, weighted by where (name/description beats body), phrase bonus.
  let keyword = 0;
  let phraseMissing = false;
  if (p.terms.length > 0) {
    let covered = 0;
    for (const t of p.terms) {
      const inHead = headTokens.has(t) || head.includes(t);
      const n = bodyCounts.get(t) ?? 0;
      covered += inHead ? 1 : n >= 3 ? 0.9 : n >= 1 ? 0.6 : 0;
    }
    keyword = (covered / p.terms.length) * 30;
    const phrases = productPhrases(p);
    const phraseHits = phrases.reduce((a, ph) => a + countPhrase(all, ph), 0);
    if (phraseHits > 0) keyword += Math.min(10, 4 + phraseHits * 2);
    keyword = Math.min(40, keyword);
    phraseMissing = phrases.length > 0 && p.products.some((x) => x.includes(" ")) && phraseHits === 0;
    const missing = p.terms.filter((t) => !headTokens.has(t) && !bodyCounts.has(t));
    if (missing.length === p.terms.length) reasons.push(`none of the keywords (${p.terms.join(", ")}) appear`);
    else if (missing.length) reasons.push(`missing keyword: ${missing.join(", ")}`);
    else if (phraseMissing) reasons.push(`words appear separately but never "${p.products[0]}"${p.related.length ? ` (or ${phrases.slice(2, 4).join(", ")})` : ""}`);
    else reasons.push(phraseHits > 0 ? `mentions "${p.products[0]}" ${phraseHits}×` : "all keywords appear");
  } else {
    keyword = 20;
  }

  // Business type (20).
  let businessType = 0;
  const wanted = p.businessTypes.length ? p.businessTypes : [];
  if (wanted.length) {
    const vocab = [...new Set(wanted.flatMap((t) => TYPE_VOCAB[t] ?? [t]))];
    const hits = vocab.filter((v) => all.includes(v));
    businessType = Math.min(20, hits.length * 5);
    if (hits.length) reasons.push(`business type signals: ${hits.slice(0, 4).join(", ")}`);
    else reasons.push(`no ${wanted.join("/")} signals`);
  } else {
    businessType = Math.min(20, COMMERCE_WORDS.filter((w) => all.includes(w)).length * 4);
  }

  // Country (20): contradicting hard evidence wins over mentions.
  let country = 10;
  if (p.countryCode) {
    const cc = p.countryCode;
    const tld = tldCountry(x.domain);
    const evidence = [x.phoneCountry, x.countryCode, tld].filter(Boolean) as string[];
    const words = COUNTRY_WORDS[cc];
    const mentions =
      (words ? (raw.match(new RegExp(words.source, "gi")) ?? []).length : p.countryName && all.includes(p.countryName.toLowerCase()) ? 1 : 0) +
      (cc === "US" ? (raw.match(US_STATE_ZIP) ?? []).length : 0);
    const otherMention = Object.entries(COUNTRY_WORDS).find(([k, re]) => k !== cc && re.test(raw))?.[0] ?? null;
    if (evidence.includes(cc)) {
      country = 20;
      reasons.push(`located in ${cc} (${x.phoneCountry === cc ? "phone" : x.countryCode === cc ? "address/source" : "domain"})`);
    } else if (evidence.length > 0) {
      country = mentions > 0 ? 8 : 0;
      reasons.push(`evidence points to ${evidence.join("/")}, not ${cc}`);
    } else if (mentions > 0) {
      country = Math.min(18, 10 + mentions * 2);
      reasons.push(`mentions ${cc}`);
    } else {
      country = otherMention ? 0 : 8;
      reasons.push(otherMention ? `site mentions ${otherMention}, never ${cc}` : "country unknown");
    }
  }

  // Content type (10).
  let contentType = 10;
  if (isDirectoryDomain(x.domain) || NEWS_OR_REFERENCE_DOMAINS.test(`${x.domain ?? ""}.`)) {
    contentType = 0;
    reasons.push("directory, news or reference site");
  } else {
    const nonBusiness = (body.match(NON_BUSINESS) ?? []).length;
    const commerce = COMMERCE_WORDS.filter((w) => body.includes(w)).length;
    if (nonBusiness >= 4 && nonBusiness > commerce) {
      contentType = 2;
      reasons.push("looks like a blog/news/article site");
    } else if (ORGANIZATION_NAME.test(`${x.name ?? ""} ${x.description ?? ""}`) || ORGANIZATION_SELF.test(body)) {
      contentType = 2;
      reasons.push("looks like an association or non-profit, not a business");
    }
  }

  // Contactability (10).
  const contact = (x.hasEmail ? 5 : 0) + (x.hasPhone ? 3 : 0) + (x.hasContactPage ? 2 : 0);

  let score = Math.round(keyword + businessType + country + contentType + contact);
  // No keyword at all, or a hard country mismatch, caps the score: such a business is not what was asked for.
  if (p.terms.length > 0 && keyword < 5) score = Math.min(score, 25);
  // Multi-word product never named as such ("leather" and "jacket" on unrelated pages): not a match.
  if (phraseMissing) score = Math.min(score, 35);
  if (p.countryCode && country === 0) score = Math.min(score, 30);
  if (contentType === 2) score = Math.min(score, 35);
  if (contentType === 0) score = Math.min(score, 20);
  return { score: Math.max(0, Math.min(100, score)), reasons, breakdown: { keyword: Math.round(keyword), businessType, country, contentType, contact } };
}

/** Quick pre-crawl check on a search result: only hard rejections (directory/news, wrong country). */
export function precheckCandidate(p: RelevanceProfile, c: { domain: string | null; countryCode?: string | null }): string | null {
  if (!c.domain) return "no website";
  if (isDirectoryDomain(c.domain)) return "directory, marketplace or social site";
  if (NEWS_OR_REFERENCE_DOMAINS.test(`${c.domain}.`)) return "news or reference site";
  if (p.countryCode && c.countryCode && c.countryCode.toUpperCase() !== p.countryCode) return `based in ${c.countryCode}, not ${p.countryCode}`;
  return null;
}

export const isB2BType = (t: string) => B2B_TYPES.has(t);
