import { findPhrases, hasPhrase, normalizeText, stripPhrases, wordCount } from "./text";
import { TARGET_CATEGORIES, type BusinessCategory, type IndustryTaxonomy, type TargetCategory } from "./taxonomy";
import { detectUnrelated, type UnrelatedHit } from "./unrelated";

/**
 * Industry-aware business classification. Two separate answers:
 *
 *   industryRelevance (0-100)       is this business in the requested industry?
 *   category + businessTypeConfidence   which kind of business is it (contractor,
 *                                    supplier, manufacturer, related, unrelated)?
 *
 * Evidence is weighed by where it was seen: encyclopedic metadata and the
 * site's own name/title outweigh body text, and generic words ("service",
 * "installation", "contractor") never prove an industry on their own.
 * Pure function: no I/O.
 */

export interface BusinessEvidence {
  name?: string | null;
  domain?: string | null;
  /** Short description from the source (Wikipedia/Wikidata description, search snippet). */
  sourceDescription?: string | null;
  /** Longer summary from the source (encyclopedia intro, search snippet). */
  sourceSnippet?: string | null;
  /** Title of the search result. */
  searchTitle?: string | null;
  /** Encyclopedic classes (Wikidata "instance of" labels). */
  instanceOf?: string[];
  /** Encyclopedic industries (Wikidata P452 labels). */
  industries?: string[];
  /** A category the source itself assigned (OpenStreetMap tag, directory category) — never the job's own category. */
  sourceCategory?: string | null;
  /** The site's own <title> and meta description. */
  title?: string | null;
  metaDescription?: string | null;
  /** schema.org @type values found on the site. */
  schemaTypes?: string[];
  /** Visible text of the crawled pages. */
  siteText?: string | null;
}

export interface Classification {
  taxonomyId: string;
  /** Industry the business belongs to: the taxonomy label, or what it is instead ("Government website"). */
  industry: string;
  industryRelevance: number;
  category: BusinessCategory;
  /** "Roofing Supplier", "Government website". */
  label: string;
  subtypes: string[];
  businessTypeConfidence: number;
  /** Per-category evidence points (for the explanation). */
  categoryPoints: Record<TargetCategory, number>;
  unrelatedKind: string | null;
  positive: string[];
  negative: string[];
  /** SEARCH: only source/search metadata was available; SITE: the website was read too. */
  basis: "SEARCH" | "SITE";
  /** Industry evidence was found only in adjacent sectors (building materials, insulation…). */
  adjacentOnly: boolean;
}

interface Field {
  key: string;
  label: string;
  text: string;
  weight: number;
}

const DOMAIN_MIN_LEN = 6;
/** Relevance when a field names the industry: what the business says it is counts most. */
const IDENTITY_BASE: Record<string, number> = {
  sourceDescription: 70,
  instanceOf: 70,
  sourceCategory: 70,
  name: 60,
  sourceSnippet: 60,
  title: 55,
  metaDescription: 55,
  searchTitle: 50,
};

function fields(e: BusinessEvidence): Field[] {
  const f: Field[] = [
    { key: "name", label: "name", text: normalizeText(e.name), weight: 3 },
    { key: "sourceDescription", label: "source description", text: normalizeText(e.sourceDescription), weight: 4 },
    { key: "sourceSnippet", label: "source summary", text: normalizeText(e.sourceSnippet), weight: 3 },
    { key: "searchTitle", label: "search title", text: normalizeText(e.searchTitle), weight: 2 },
    { key: "instanceOf", label: "encyclopedic class", text: normalizeText((e.instanceOf ?? []).join("; ")), weight: 4 },
    { key: "sourceCategory", label: "source category", text: normalizeText(e.sourceCategory), weight: 3 },
    { key: "title", label: "site title", text: normalizeText(e.title), weight: 2 },
    { key: "metaDescription", label: "site description", text: normalizeText(e.metaDescription), weight: 2 },
  ];
  return f.filter((x) => x.text.length > 0);
}

const clamp = (n: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, Math.round(n)));

export function classifyBusinessEvidence(tax: IndustryTaxonomy, e: BusinessEvidence): Classification {
  const positive: string[] = [];
  const negative: string[] = [];
  const head = fields(e).map((f) => ({ ...f, text: stripPhrases(f.text, tax.falseFriends) }));
  const rawBody = normalizeText(e.siteText);
  const body = stripPhrases(rawBody, tax.falseFriends);
  const basis: Classification["basis"] = rawBody.length > 200 ? "SITE" : "SEARCH";

  // ---- Industry relevance ----
  // Identity evidence: the strongest field that names the industry sets the base; each further field adds a little.
  let headPoints = 0;
  let identity = 0;
  let identityFields = 0;
  for (const f of head) {
    const hit = findPhrases(f.text, tax.core);
    if (hit.found.length) {
      headPoints += f.weight;
      identity = Math.max(identity, IDENTITY_BASE[f.key] ?? 50);
      identityFields++;
      positive.push(`${f.label} mentions "${hit.found[0]}"`);
    }
  }
  let relevance = identity > 0 ? identity + Math.min(20, (identityFields - 1) * 8) : 0;

  const industryHit = (e.industries ?? []).find((i) => tax.wikidataIndustries.some((w) => hasPhrase(normalizeText(i), w)) || findPhrases(normalizeText(i), tax.core).found.length > 0);
  if (industryHit) {
    relevance += 45;
    positive.push(`encyclopedic industry: ${industryHit}`);
  }
  const schemaHit = (e.schemaTypes ?? []).find((t) => tax.schemaTypes[t]);
  if (schemaHit) {
    relevance += 40;
    positive.push(`schema.org type ${schemaHit}`);
  }
  const domain = (e.domain ?? "").toLowerCase();
  const domainWord = tax.core.find((c) => !c.includes(" ") && c.length >= DOMAIN_MIN_LEN && domain.includes(c.replace(/-/g, "")));
  if (domainWord) {
    relevance += 10;
    positive.push(`domain contains "${domainWord}"`);
  }

  const bodyCore = findPhrases(body, tax.core);
  const words = Math.max(1, wordCount(body));
  if (bodyCore.found.length) {
    let bodyScore = Math.min(50, bodyCore.found.length * 6 + Math.min(20, bodyCore.total));
    // A handful of passing mentions on a large site (a city's "roofing permit" page) is not a roofing business.
    const per1000 = (bodyCore.total / words) * 1000;
    if (bodyCore.found.length <= 2 && per1000 < 1.5) bodyScore *= 0.4;
    // With identity evidence the body confirms; without it, a site that is clearly about the industry stands on its own.
    relevance += identity > 0 ? bodyScore * 0.6 : bodyScore + (bodyScore >= 30 ? 15 : 0);
    positive.push(`site text: ${bodyCore.found.slice(0, 4).map((p) => `"${p}"`).join(", ")} (${bodyCore.total}×)`);
  }
  const anyCore = headPoints > 0 || bodyCore.found.length > 0 || Boolean(industryHit) || Boolean(schemaHit) || Boolean(domainWord);
  if (anyCore) {
    const sup = findPhrases(`${head.map((f) => f.text).join(" ")} ${body}`, tax.supporting);
    relevance += Math.min(8, sup.found.length * 2);
  }

  // Adjacent sectors keep a candidate alive (worth crawling) but never qualify it.
  let adjacentOnly = false;
  if (!anyCore) {
    const adjHead = head.filter((f) => findPhrases(f.text, tax.adjacent).found.length > 0);
    const adjBody = findPhrases(body, tax.adjacent);
    const adj = Math.min(45, adjHead.reduce((a, f) => a + f.weight * 4, 0) + adjBody.found.length * 3);
    relevance = adj;
    adjacentOnly = adj > 0;
    if (adjHead.length) positive.push(`adjacent sector: ${findPhrases(adjHead[0].text, tax.adjacent).found[0]} (${adjHead[0].label})`);
    const looked = [head.length ? "name/description" : null, basis === "SITE" ? "website" : null].filter(Boolean).join(" or ");
    negative.push(`no ${tax.label.toLowerCase()} evidence in ${looked || "the available data"}`);
  }
  relevance = clamp(relevance);

  // ---- Unrelated kinds ----
  const unrelated = detectUnrelated({
    domain: e.domain,
    classes: e.instanceOf,
    description: e.sourceDescription,
    industries: e.industries,
    ownTitle: e.title ?? e.searchTitle,
    ownDescription: e.metaDescription,
    snippet: e.sourceSnippet,
    name: e.name,
    schemaTypes: e.schemaTypes,
  });
  // Industry evidence in the business's own identity (name, description, class, industry) — body text alone does not count.
  const identityCore = head.some((f) => ["name", "sourceDescription", "instanceOf", "title", "metaDescription", "sourceCategory"].includes(f.key) && findPhrases(f.text, tax.core).found.length > 0) || Boolean(industryHit) || Boolean(schemaHit);
  const hard = unrelated.find((h) => h.kind.hard && h.strength >= 70 && (!identityCore || h.kind.id === "GOVERNMENT" || h.kind.id === "EDUCATION"));
  const soft = unrelated.find((h) => !h.kind.hard && h.strength >= 70);

  // ---- Business category ----
  const points = categoryPoints(tax, head, body, e.schemaTypes ?? []);
  const ranked = [...TARGET_CATEGORIES].sort((a, b) => points[b] - points[a]);
  let best: TargetCategory = ranked[0];
  const second = points[ranked[1]];
  let typeConfidence = typeConf(points[best], second);
  if (points[best] === 0) typeConfidence = 0;

  let category: BusinessCategory = best;
  let label = tax.categoryLabels[best];
  let industry = tax.label;
  let unrelatedKind: string | null = null;

  if (hard) {
    category = "UNRELATED";
    unrelatedKind = hard.kind.id;
    label = hard.kind.label;
    industry = hard.kind.label;
    typeConfidence = hard.strength;
    relevance = Math.min(relevance, 10);
    negative.unshift(`${hard.kind.label}: ${hard.where}`);
  } else if (soft && (relevance < 35 || adjacentOnly || (soft.strength >= 90 && !identityCore))) {
    // (strength >= 90: the description/class says what it IS — an oil company that mentions "roofing materials" stays an oil company.)
    category = "UNRELATED";
    unrelatedKind = soft.kind.id;
    label = soft.kind.label;
    industry = soft.kind.label;
    typeConfidence = soft.strength;
    relevance = Math.min(relevance, 20);
    negative.unshift(`${soft.kind.label}: ${soft.where}`);
  } else if (soft && ["ASSOCIATION", "SOFTWARE", "ENGINEERING", "MEDIA"].includes(soft.kind.id) && soft.strength >= 85) {
    // In the industry, but serving it rather than doing the work: an association, software vendor, consultant.
    category = "RELATED";
    best = "RELATED";
    label = `${tax.label} ${soft.kind.id === "ASSOCIATION" ? "Association" : soft.kind.id === "SOFTWARE" ? "Software Provider" : soft.kind.id === "MEDIA" ? "Publication" : "Consultant"}`;
    typeConfidence = Math.max(typeConfidence, soft.strength - 5);
    positive.push(`${soft.kind.label.toLowerCase()}: ${soft.where}`);
  } else if (soft) {
    negative.push(`also looks like: ${soft.kind.label.toLowerCase()} (${soft.where})`);
  }
  // Neighbouring sector in its identity ("building products company") with only faint industry mentions: review, not reject.
  if (category !== "UNRELATED" && !adjacentOnly && relevance < 35 && relevance > 0) {
    const adj = head.find((f) => findPhrases(f.text, tax.adjacent).found.length > 0);
    if (adj) {
      relevance = 40;
      positive.push(`adjacent sector: ${findPhrases(adj.text, tax.adjacent).found[0]} (${adj.label}) with some ${tax.label.toLowerCase()} mentions`);
    }
  }
  // No industry evidence at all: whatever kind of business it is, it is not one of this industry's.
  if (category !== "UNRELATED" && !adjacentOnly && relevance < 25) {
    category = "UNRELATED";
    unrelatedKind = "OTHER_INDUSTRY";
    label = `Not a ${tax.label.toLowerCase()} business`;
    industry = "Other industry";
    typeConfidence = basis === "SITE" ? 85 : 65;
  }

  const subtypes = category === "UNRELATED" ? [] : pickSubtypes(tax, best, head, body);
  if (category !== "UNRELATED" && subtypes.length && points[best] > 0) label = subtypes[0];
  if (category !== "UNRELATED" && points[best] === 0) {
    label = `${tax.label} business (type unclear)`;
    negative.push("business type unclear (no contractor, supplier or manufacturer evidence)");
  }

  return {
    taxonomyId: tax.id,
    industry: category === "UNRELATED" ? industry : tax.label,
    industryRelevance: clamp(relevance),
    category,
    label,
    subtypes,
    businessTypeConfidence: clamp(typeConfidence),
    categoryPoints: points,
    unrelatedKind,
    positive: [...new Set(positive)].slice(0, 8),
    negative: [...new Set(negative)].slice(0, 6),
    basis,
    adjacentOnly,
  };
}

function typeConf(best: number, second: number): number {
  if (best <= 0) return 0;
  const strength = Math.min(1, best / 8);
  const margin = best / (best + second);
  return Math.min(98, 100 * strength * (0.35 + 0.65 * margin));
}

/** Evidence points per category. Identity fields weigh more than body text; contractor-program wording counts for manufacturers/suppliers. */
function categoryPoints(tax: IndustryTaxonomy, head: Field[], body: string, schemaTypes: string[]): Record<TargetCategory, number> {
  const pts: Record<TargetCategory, number> = { CONTRACTOR: 0, SUPPLIER: 0, MANUFACTURER: 0, RELATED: 0 };
  // Manufacturer/supplier sites talk *about* contractors ("find a contractor", "for contractors"): not contractor evidence.
  const program = findPhrases(body, tax.contractorProgramTerms);
  const cleanBody = stripPhrases(body, tax.contractorProgramTerms);
  const headClean = head.map((f) => ({ ...f, text: stripPhrases(f.text, tax.contractorProgramTerms) }));
  let headTotal = 0;
  for (const c of TARGET_CATEGORIES) {
    for (const f of headClean) {
      const hit = findPhrases(f.text, tax.categoryTerms[c]);
      if (hit.found.length) {
        const add = Math.min(f.weight * 2.5, hit.found.length * f.weight * 1.5);
        pts[c] += add;
        headTotal += add;
      }
    }
  }
  for (const t of schemaTypes) if (tax.schemaTypes[t]) pts[tax.schemaTypes[t]] += 8;
  // Body evidence counts in full when the identity is silent, at half weight otherwise.
  const bodyWeight = headTotal >= 6 ? 0.5 : 1;
  for (const c of TARGET_CATEGORIES) {
    if (c === "RELATED") continue; // "members", "app", "training" appear on every business site
    const hit = findPhrases(cleanBody, tax.categoryTerms[c]);
    pts[c] += bodyWeight * Math.min(15, hit.found.length * 1.5 + Math.min(6, hit.total / 3));
  }
  if (program.found.length) {
    pts.MANUFACTURER += Math.min(6, program.found.length * 2);
    pts.SUPPLIER += Math.min(3, program.found.length);
  }
  for (const c of TARGET_CATEGORIES) pts[c] = Math.round(pts[c] * 10) / 10;
  return pts;
}

function pickSubtypes(tax: IndustryTaxonomy, cat: TargetCategory, head: Field[], body: string): string[] {
  const all = `${head.map((f) => f.text).join(" ")} ${body}`;
  return tax.subtypes
    .filter((s) => s.category === cat)
    .map((s) => ({ s, n: findPhrases(all, s.terms).total }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n)
    .slice(0, 2)
    .map((x) => x.s.label);
}

export type { UnrelatedHit };
