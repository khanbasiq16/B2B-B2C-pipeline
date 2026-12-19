import { and, eq, isNull, or, sql } from "drizzle-orm";
import type { CountryCode } from "libphonenumber-js";
import { db } from "../../db/client";
import { businessLeadMatches, businessLeads, discoveryResults } from "../../db/schema";
import { normalizeDomain, normalizeUrl } from "../../lib/cleaning";
import { isDirectoryDomain } from "../discovery/search/directories";
import { describePhone } from "../discovery/extraction/phones";
import { isFreeMail } from "../discovery/identity/matching";
import { countryCodeFor, countryNameFor } from "./countries";
import { isSyntaxValid, normalizeEmailAddress } from "./emailValidation";
import { identityKey, normalizedName, scoreBusinessMatch, type IdentityFields } from "./identity";
import type { NormalizedBusiness } from "./sources/types";

type BusinessLead = typeof businessLeads.$inferSelect;

export type IngestOutcome = "CREATED" | "MERGED" | "FLAGGED" | "SKIPPED";

export interface IngestResult {
  outcome: IngestOutcome;
  businessLeadId: string | null;
  /** The lead should be (re)crawled. */
  needsCrawl: boolean;
  skipReason?: string;
  matchScore?: number;
}

export interface PreparedBusiness extends IdentityFields {
  externalId: string;
  sourceUrl: string | null;
  companyName: string;
  nameIsGuess: boolean;
  website: string | null;
  phoneRaw: string | null;
  phoneCountry: string | null;
  state: string | null;
  country: string | null;
  postalCode: string | null;
  category: string | null;
  description: string | null;
  social: Record<string, string>;
}

/** Cleans a source record: homepage URL, domain, E.164 phone (no invented country), valid email. */
export function prepareBusiness(nb: NormalizedBusiness, defaultCountry: string | null): PreparedBusiness {
  const countryCode = (nb.countryCode?.toUpperCase() || countryCodeFor(nb.country) || defaultCountry || null) as CountryCode | null;
  let website: string | null = null;
  let domain: string | null = null;
  const url = nb.website ? normalizeUrl(nb.website) : null;
  if (url) {
    try {
      const origin = new URL(url).origin;
      const d = normalizeDomain(origin);
      if (d && d.includes(".") && !isDirectoryDomain(d)) {
        website = origin;
        domain = d;
      }
    } catch {
      // unusable URL
    }
  }
  const phone = describePhone(nb.phone, countryCode);
  const email = nb.email ? normalizeEmailAddress(nb.email) : null;
  return {
    externalId: nb.externalId,
    sourceUrl: nb.sourceUrl ?? null,
    companyName: nb.companyName.trim().slice(0, 200),
    nameIsGuess: Boolean(nb.nameIsGuess),
    website,
    domain,
    email: email && isSyntaxValid(email) ? email : null,
    phone: phone?.e164 ?? null,
    phoneRaw: phone?.original ?? null,
    phoneCountry: phone?.country ?? null,
    address: nb.address?.trim() || null,
    city: nb.city?.trim() || null,
    state: nb.state?.trim() || null,
    countryCode,
    country: nb.country?.trim() || countryNameFor(countryCode),
    postalCode: nb.postalCode?.trim() || null,
    category: nb.category?.trim() || null,
    description: nb.description?.trim().slice(0, 1000) || null,
    social: nb.social ?? {},
  };
}

/** Fill-blanks merge: existing values are never overwritten by a new source. */
export function mergeFields(existing: BusinessLead, p: PreparedBusiness): Partial<typeof businessLeads.$inferInsert> {
  const u: Partial<typeof businessLeads.$inferInsert> = {};
  const fill = <K extends keyof BusinessLead & keyof typeof u>(k: K, v: unknown) => {
    if ((existing[k] === null || existing[k] === undefined || existing[k] === "") && v !== null && v !== undefined && v !== "") (u as any)[k] = v;
  };
  fill("website", p.website);
  fill("domain", p.domain);
  fill("email", p.email);
  fill("phone", p.phone);
  fill("phoneRaw", p.phoneRaw);
  fill("phoneCountry", p.phoneCountry);
  fill("address", p.address);
  fill("city", p.city);
  fill("state", p.state);
  fill("country", p.country);
  fill("countryCode", p.countryCode);
  fill("postalCode", p.postalCode);
  fill("category", p.category);
  fill("description", p.description);
  // A guessed name (domain or page title) gives way to a real one.
  if (!p.nameIsGuess && existing.domain && existing.companyName === existing.domain) {
    u.companyName = p.companyName;
    u.normalizedName = normalizedName(p.companyName);
  }
  const social = { ...p.social, ...(existing.social ?? {}) };
  if (Object.keys(social).length !== Object.keys(existing.social ?? {}).length) u.social = social;
  return u;
}

async function findCandidates(p: PreparedBusiness): Promise<BusinessLead[]> {
  const conds = [
    p.phone ? eq(businessLeads.phone, p.phone) : undefined,
    p.email && !isFreeMail(p.email) ? eq(businessLeads.email, p.email) : undefined,
    p.city ? and(eq(businessLeads.normalizedName, normalizedName(p.companyName)), sql`lower(${businessLeads.city}) = ${p.city.toLowerCase()}`) : undefined,
  ].filter(Boolean);
  if (conds.length === 0) return [];
  return db
    .select()
    .from(businessLeads)
    .where(and(isNull(businessLeads.duplicateOfId), or(...(conds as any[]))))
    .limit(10);
}

function needsCrawl(lead: BusinessLead, recrawlDays: number): boolean {
  if (!lead.website) return false;
  if (lead.crawlStatus === "PENDING") return true;
  if (!lead.lastCrawledAt) return true;
  return Date.now() - lead.lastCrawledAt.getTime() > recrawlDays * 86_400_000;
}

async function recordResult(jobId: string, sourceId: string, p: PreparedBusiness, r: IngestResult, raw: NormalizedBusiness) {
  await db
    .insert(discoveryResults)
    .values({
      jobId,
      sourceId,
      businessLeadId: r.businessLeadId,
      externalId: p.externalId.slice(0, 500),
      sourceUrl: p.sourceUrl,
      record: raw as unknown as Record<string, unknown>,
      outcome: r.outcome,
      skipReason: r.skipReason ?? null,
      matchScore: r.matchScore ?? null,
    })
    .onConflictDoNothing();
}

/**
 * Adds one source record to the Lead Database. Concurrency-safe: the unique
 * identity_key index decides between racing inserts; the loser merges.
 */
export async function ingestBusiness(
  jobId: string,
  sourceId: string,
  raw: NormalizedBusiness,
  opts: { requireWebsite: boolean; defaultCountry: string | null; recrawlDays: number; rejectReason?: string | null }
): Promise<IngestResult> {
  const p = prepareBusiness(raw, opts.defaultCountry);
  if (opts.rejectReason) {
    // Filtered before crawling (relevance pre-check): recorded, never added to the Lead Database.
    const r: IngestResult = { outcome: "SKIPPED", businessLeadId: null, needsCrawl: false, skipReason: opts.rejectReason };
    await recordResult(jobId, sourceId, p, r, raw);
    return r;
  }
  if (opts.requireWebsite && !p.domain) {
    const r: IngestResult = { outcome: "SKIPPED", businessLeadId: null, needsCrawl: false, skipReason: raw.website ? "website is a directory/social site or invalid" : "no website" };
    await recordResult(jobId, sourceId, p, r, raw);
    return r;
  }

  const key = identityKey({ ...p, externalId: p.externalId });
  const mergeInto = async (target: BusinessLead, score: number): Promise<IngestResult> => {
    const u = mergeFields(target, p);
    if (Object.keys(u).length > 0) await db.update(businessLeads).set({ ...u, updatedAt: new Date() }).where(eq(businessLeads.id, target.id));
    const [fresh] = await db.select().from(businessLeads).where(eq(businessLeads.id, target.id));
    const r: IngestResult = { outcome: "MERGED", businessLeadId: target.id, needsCrawl: needsCrawl(fresh ?? target, opts.recrawlDays), matchScore: score };
    await recordResult(jobId, sourceId, p, r, raw);
    return r;
  };

  const [sameKey] = await db.select().from(businessLeads).where(eq(businessLeads.identityKey, key)).limit(1);
  if (sameKey) return mergeInto(sameKey.duplicateOfId ? ((await db.select().from(businessLeads).where(eq(businessLeads.id, sameKey.duplicateOfId)))[0] ?? sameKey) : sameKey, 100);

  let best: { lead: BusinessLead; score: number; confidence: string; signals: unknown[] } | null = null;
  for (const c of await findCandidates(p)) {
    const m = scoreBusinessMatch(p, c);
    if (!best || m.score > best.score) best = { lead: c, score: m.score, confidence: m.confidence, signals: m.signals };
  }
  if (best?.confidence === "HIGH") return mergeInto(best.lead, best.score);

  const [inserted] = await db
    .insert(businessLeads)
    .values({
      identityKey: key,
      companyName: p.companyName,
      normalizedName: normalizedName(p.companyName),
      domain: p.domain,
      website: p.website,
      email: p.email,
      phone: p.phone,
      phoneRaw: p.phoneRaw,
      phoneCountry: p.phoneCountry,
      address: p.address,
      city: p.city,
      state: p.state,
      country: p.country,
      countryCode: p.countryCode,
      postalCode: p.postalCode,
      category: p.category,
      description: p.description,
      social: p.social,
      crawlStatus: p.website ? "PENDING" : "SKIPPED",
    })
    .onConflictDoNothing({ target: businessLeads.identityKey })
    .returning();
  if (!inserted) {
    const [winner] = await db.select().from(businessLeads).where(eq(businessLeads.identityKey, key)).limit(1);
    if (winner) return mergeInto(winner, 100);
    throw new Error("business lead insert conflict could not be resolved");
  }

  let outcome: IngestOutcome = "CREATED";
  if (best?.confidence === "MEDIUM") {
    outcome = "FLAGGED";
    await db
      .insert(businessLeadMatches)
      .values({ businessLeadId: inserted.id, matchedBusinessLeadId: best.lead.id, score: best.score, signals: best.signals as any, decision: "FLAGGED" })
      .onConflictDoNothing();
  }
  const r: IngestResult = { outcome, businessLeadId: inserted.id, needsCrawl: Boolean(inserted.website), matchScore: best?.score };
  await recordResult(jobId, sourceId, p, r, raw);
  return r;
}
