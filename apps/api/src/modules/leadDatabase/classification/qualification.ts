import type { Classification } from "./classifier";
import type { CountryDecision } from "./country";
import { TARGET_CATEGORIES, type IndustryTaxonomy, type TargetCategory } from "./taxonomy";

/**
 * Final lead decision from five separate scores — never one blended number:
 *
 *   industry relevance, business type confidence, geographic confidence,
 *   contact data quality, source reliability.
 *
 * A phone number or a US address never qualifies a business by itself.
 */

export const LEAD_STATUSES = ["QUALIFIED", "REJECTED", "NEEDS_REVIEW", "PARTIALLY_ENRICHED", "CONTACT_MISSING", "CRAWL_FAILED"] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export interface QualificationSettings {
  /** Business categories the job wants. */
  businessTypes: TargetCategory[];
  /** Industry relevance needed to qualify. */
  minIndustryRelevance: number;
  /** Below this the lead is rejected; between this and minIndustryRelevance it needs review. */
  reviewFloor: number;
  /** Business type confidence needed to qualify. */
  minBusinessTypeConfidence: number;
  /** CONFIRMED: only confirmed countries qualify; LIKELY: likely is enough. UNKNOWN always goes to review. */
  countryRequirement: "CONFIRMED" | "LIKELY";
  /** The job asked for specific business types (chosen, or named in its keywords); otherwise an unclear type is acceptable. */
  typeRequired?: boolean;
}

export const DEFAULT_QUALIFICATION: QualificationSettings = {
  businessTypes: ["CONTRACTOR", "SUPPLIER", "MANUFACTURER"],
  minIndustryRelevance: 60,
  reviewFloor: 35,
  minBusinessTypeConfidence: 50,
  countryRequirement: "LIKELY",
};

export interface QualificationInput {
  classification: Classification;
  country: CountryDecision;
  crawlStatus: string;
  /** Kept emails (after contact assessment) and phones on the business's own site or source. */
  contacts: { businessEmails: number; otherEmails: number; phones: number; contactQuality: number };
  sourceReliability: number;
  settings: QualificationSettings;
  taxonomy: IndustryTaxonomy;
  /** The source described the business (encyclopedia description, search snippet, class). */
  hasSourceDescription?: boolean;
}

export interface QualificationScores {
  industryRelevance: number;
  businessTypeConfidence: number;
  geographicConfidence: number;
  contactQuality: number;
  sourceReliability: number;
}

export interface QualificationDecision {
  status: LeadStatus;
  /** "Qualified as Roofing Supplier" / "Rejected: Government website, unrelated to roofing". */
  decision: string;
  reasons: string[];
  scores: QualificationScores;
}

const TYPE_PLURAL: Record<TargetCategory, string> = { CONTRACTOR: "contractors", SUPPLIER: "suppliers", MANUFACTURER: "manufacturers", RELATED: "related businesses" };

export function describeBusinessTypes(types: TargetCategory[], tax: IndustryTaxonomy): string {
  if (TARGET_CATEGORIES.every((t) => types.includes(t))) return `all ${tax.label.toLowerCase()} businesses incl. related`;
  if (["CONTRACTOR", "SUPPLIER", "MANUFACTURER"].every((t) => types.includes(t as TargetCategory))) return `all ${tax.label.toLowerCase()} businesses`;
  return types.map((t) => TYPE_PLURAL[t]).join(" + ");
}

export function qualifyLead(x: QualificationInput): QualificationDecision {
  const c = x.classification;
  const s = x.settings;
  const industryWord = x.taxonomy.label.toLowerCase();
  const scores: QualificationScores = {
    industryRelevance: c.industryRelevance,
    businessTypeConfidence: c.businessTypeConfidence,
    geographicConfidence: x.country.wanted ? (x.country.status === "MISMATCH" ? 0 : x.country.confidence) : 100,
    contactQuality: x.contacts.contactQuality,
    sourceReliability: Math.round(x.sourceReliability * 100),
  };
  const reasons: string[] = [
    `Industry: ${c.industry} — relevance ${c.industryRelevance}/100`,
    `Business type: ${c.label} — confidence ${c.businessTypeConfidence}/100`,
    `Country: ${x.country.summary}`,
  ];
  const crawlFailed = x.crawlStatus === "FAILED" || x.crawlStatus === "BLOCKED_BY_ROBOTS";
  const notCrawled = x.crawlStatus === "PENDING" || x.crawlStatus === "SKIPPED";
  const done = (status: LeadStatus, decision: string, extra: string[] = []): QualificationDecision => ({ status, decision, reasons: [...extra, ...reasons, ...c.positive.map((p) => `+ ${p}`), ...c.negative.map((n) => `− ${n}`)].slice(0, 16), scores });

  // 0. Nothing to judge: the site could not be read and the source said nothing about the business.
  // Missing evidence is not negative evidence — a person should look, not the filter.
  const nothingKnown = c.basis === "SEARCH" && (c.unrelatedKind === null || c.unrelatedKind === "OTHER_INDUSTRY") && !x.hasSourceDescription;
  if (nothingKnown && c.industryRelevance < s.minIndustryRelevance) {
    const why = crawlFailed ? "website could not be crawled" : notCrawled ? "website not crawled yet" : "website had no readable text";
    return done("NEEDS_REVIEW", `Needs review: ${why} and the source gave no description to classify`);
  }
  // A generic description ("American manufacturing company") and no readable website: unproven, not disproven.
  if (c.unrelatedKind === "OTHER_INDUSTRY" && c.basis === "SEARCH" && (crawlFailed || notCrawled) && x.country.status !== "MISMATCH") {
    return done("NEEDS_REVIEW", `Needs review: ${crawlFailed ? "website could not be crawled" : "website not crawled yet"}; the source description does not mention ${industryWord}`);
  }
  // 1. Not this industry at all.
  if (c.category === "UNRELATED" && c.businessTypeConfidence >= 60) {
    return done("REJECTED", `Rejected: ${c.label}, unrelated to ${industryWord}`);
  }
  if (c.industryRelevance < s.reviewFloor) {
    return done("REJECTED", `Rejected: no ${industryWord} evidence (relevance ${c.industryRelevance}/100)`);
  }
  // 2. Wrong country (hard evidence elsewhere, none here).
  if (x.country.status === "MISMATCH") return done("REJECTED", `Rejected: ${x.country.summary}`);
  // 3. In the industry, but not a business type the job wants.
  const cat = c.category as TargetCategory;
  if (c.category !== "UNRELATED" && !s.businessTypes.includes(cat) && c.businessTypeConfidence >= s.minBusinessTypeConfidence) {
    return done("REJECTED", `Rejected: ${c.label} — the job wants ${describeBusinessTypes(s.businessTypes, x.taxonomy)}`);
  }
  // 4. Uncertain: review instead of auto-qualifying.
  const review: string[] = [];
  if (c.industryRelevance < s.minIndustryRelevance) review.push(`industry relevance ${c.industryRelevance} < ${s.minIndustryRelevance}`);
  if (c.businessTypeConfidence < s.minBusinessTypeConfidence && s.typeRequired !== false) review.push(`business type unclear (${c.businessTypeConfidence} < ${s.minBusinessTypeConfidence})`);
  if (x.country.wanted && x.country.status === "UNKNOWN") review.push("country not confirmed");
  if (x.country.wanted && s.countryRequirement === "CONFIRMED" && x.country.status === "LIKELY") review.push("country only likely");
  if (c.category === "UNRELATED") review.push(`possibly ${c.label.toLowerCase()}`);
  if (review.length) return done("NEEDS_REVIEW", `Needs review: ${review.join("; ")}`);

  // 5. Relevant: say what is missing rather than pretending contact data exists.
  const as = `${c.label}`;
  if (crawlFailed) return done("CRAWL_FAILED", `Relevant ${as}, but the website could not be crawled — no contact data yet`);
  if (notCrawled) return done("NEEDS_REVIEW", `Relevant ${as}; website not crawled yet`);
  const { businessEmails, otherEmails, phones } = x.contacts;
  if (businessEmails + otherEmails === 0 && phones === 0) return done("CONTACT_MISSING", `Relevant ${as}, but no email or phone was published on the site`);
  if (businessEmails === 0) return done("PARTIALLY_ENRICHED", `Qualified as ${as} — partially enriched (${otherEmails ? "no general business email" : "phone only"})`);
  return done("QUALIFIED", `Qualified as ${as}`);
}

/** Statuses that keep a lead in the job's results (everything except REJECTED). */
export const KEPT_STATUSES: LeadStatus[] = ["QUALIFIED", "PARTIALLY_ENRICHED", "CONTACT_MISSING", "CRAWL_FAILED", "NEEDS_REVIEW"];
