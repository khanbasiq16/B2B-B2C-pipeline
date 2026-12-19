import { env } from "../../lib/env";
import type { DiscoveryLocation } from "../../db/schema";

/**
 * Lead quality score 0–100 from weighted, independent checks. Quality is
 * separate from identity confidence. Nothing here marks a lead "verified":
 * a website existing earns only the website points.
 */

export const DEFAULT_WEIGHTS = {
  website: 12, // has a reachable business website (crawled OK)
  contactEvidence: 13, // email/phone found on the business's own site
  emailSyntax: 8,
  emailDomain: 8, // domain resolves
  mx: 10, // domain publishes MX
  phone: 10, // valid phone number
  industry: 10, // matches the job's industry/category/keywords
  location: 10, // matches the job's location
  contactPage: 6,
  sourceReliability: 7,
  freshness: 6,
} as const;

export type ScoreWeights = Record<keyof typeof DEFAULT_WEIGHTS, number>;

export function weightsFromEnv(raw = env.LEAD_SCORING_WEIGHTS): ScoreWeights {
  const w: ScoreWeights = { ...DEFAULT_WEIGHTS };
  if (!raw) return w;
  try {
    const overrides = JSON.parse(raw) as Record<string, unknown>;
    for (const [k, v] of Object.entries(overrides)) {
      if (k in w && typeof v === "number" && v >= 0 && v <= 100) w[k as keyof ScoreWeights] = v;
    }
  } catch {
    // Invalid JSON: keep defaults.
  }
  return w;
}

export interface ScoringInput {
  crawlStatus: string;
  website: string | null;
  email: string | null;
  emailStatus: string;
  phone: string | null;
  contactPageUrl: string | null;
  /** Some email/phone was extracted from the business's own website. */
  ownSiteContactEvidence: boolean;
  industryText: string; // category, description, industry hints, name
  city: string | null;
  state: string | null;
  countryCode: string | null;
  /** Best reliability (0–1) among the sources that found this lead. */
  sourceReliability: number;
  lastVerifiedAt: Date | null;
}

export interface ScoringContext {
  terms: string[];
  locations: DiscoveryLocation[];
  now?: Date;
}

export type Quality = "EXCELLENT" | "GOOD" | "AVERAGE" | "LOW";

export function qualityFor(score: number): Quality {
  if (score >= 80) return "EXCELLENT";
  if (score >= 60) return "GOOD";
  if (score >= 40) return "AVERAGE";
  return "LOW";
}

const lc = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

export function computeLeadScore(input: ScoringInput, ctx: ScoringContext, weights: ScoreWeights = weightsFromEnv()) {
  const parts: Record<string, number> = {};
  const total = Object.values(weights).reduce((a, b) => a + b, 0) || 1;
  const give = (k: keyof ScoreWeights, fraction: number) => (parts[k] = weights[k] * Math.max(0, Math.min(1, fraction)));

  give("website", input.website && input.crawlStatus === "CRAWLED" ? 1 : 0);
  give("contactEvidence", input.ownSiteContactEvidence ? 1 : 0);
  const emailOk = input.email && !["INVALID", "DISPOSABLE", "UNKNOWN"].includes(input.emailStatus);
  give("emailSyntax", emailOk ? 1 : 0);
  give("emailDomain", input.email && ["DOMAIN_VALID", "MX_VALID", "SMTP_UNCONFIRMED", "ROLE_BASED"].includes(input.emailStatus) ? 1 : 0);
  give("mx", input.email && ["MX_VALID", "SMTP_UNCONFIRMED", "ROLE_BASED"].includes(input.emailStatus) ? 1 : 0);
  give("phone", input.phone ? 1 : 0);

  const text = lc(input.industryText);
  const terms = ctx.terms.map(lc).filter((t) => t.length >= 3);
  const industryHit = terms.length === 0 ? 0.5 : terms.some((t) => text.includes(t) || t.split(/\s+/).some((w) => w.length >= 4 && text.includes(w))) ? 1 : 0;
  give("industry", industryHit);

  let locationHit = ctx.locations.length === 0 ? 0.5 : 0;
  for (const l of ctx.locations) {
    const countryOk = !l.countryCode || lc(l.countryCode) === lc(input.countryCode);
    const cityOk = !l.city || lc(l.city) === lc(input.city);
    const stateOk = !l.state || lc(l.state) === lc(input.state) || !input.state;
    if (countryOk && cityOk && stateOk) locationHit = 1;
    else if (countryOk && locationHit < 0.5) locationHit = 0.5;
  }
  give("location", locationHit);
  give("contactPage", input.contactPageUrl ? 1 : 0);
  give("sourceReliability", input.sourceReliability);
  const ageDays = input.lastVerifiedAt ? ((ctx.now ?? new Date()).getTime() - input.lastVerifiedAt.getTime()) / 86_400_000 : Infinity;
  give("freshness", ageDays <= 30 ? 1 : ageDays <= 180 ? 0.5 : 0);

  const raw = Object.values(parts).reduce((a, b) => a + b, 0);
  const score = Math.round((raw / total) * 100);
  const breakdown = Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, Math.round(v * 10) / 10]));
  return { score, quality: qualityFor(score), breakdown };
}

/** Identity confidence (0–100): how sure we are the fields describe one real business. */
export function computeConfidence(input: { sourceCount: number; crawled: boolean; ownSiteContactEvidence: boolean; hasDomain: boolean }): number {
  let c = 30;
  if (input.hasDomain) c += 20;
  c += Math.min(2, Math.max(0, input.sourceCount - 1)) * 15;
  if (input.crawled) c += 10;
  if (input.ownSiteContactEvidence) c += 10;
  return Math.min(100, c);
}
