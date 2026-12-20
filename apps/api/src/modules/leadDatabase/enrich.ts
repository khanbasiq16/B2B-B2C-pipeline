import { and, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { CountryCode } from "libphonenumber-js";
import { db } from "../../db/client";
import { businessContacts, businessLeadMatches, businessLeads, discoveryJobs, discoveryResults, websiteCrawls } from "../../db/schema";
import { env } from "../../lib/env";
import { logger } from "../../lib/logger";
import { crawlWebsite, type CrawlConfig, type CrawlResult } from "../discovery/crawler/websiteCrawler";
import { withDomainLock } from "../discovery/crawler/crawlLead";
import { isFreeMail } from "../discovery/identity/matching";
import { EMAIL_STATUS_RANK, validateEmail, type DnsResolver, type EmailStatus, type EmailValidation, systemResolver } from "./emailValidation";
import { normalizedName, scoreBusinessMatch } from "./identity";
import { computeConfidence, computeLeadScore } from "./scoring";
import { getAdapter } from "./sources/registry";
import { redis } from "../../lib/redis";
import { classifyBusiness } from "./classify";
import { assessEmails, type EmailAssessment } from "./classification/contacts";

const SLOWDOWN_WAITS = 3;
const SLOWDOWN_BASE_MS = 10 * 60_000;

/** A site rate-limited us; the crawl should be retried after `delayMs`. */
export class SiteSlowDownError extends Error {
  constructor(public delayMs: number, message: string) {
    super(message);
    this.name = "SiteSlowDownError";
  }
}
import { sourceContext, waitForSourceSlot } from "./sources/context";

const log = logger.child({ module: "leadDatabase:enrich" });

type BusinessLead = typeof businessLeads.$inferSelect;
type Job = typeof discoveryJobs.$inferSelect;

export interface EnrichOptions {
  /** Injected for tests. */
  crawl?: (url: string, cfg: CrawlConfig) => Promise<CrawlResult>;
  resolver?: DnsResolver;
}

function crawlConfig(job: Pick<Job, "maxDepth" | "maxPagesPerDomain">, country: string | null): CrawlConfig {
  return {
    userAgent: env.CRAWLER_USER_AGENT,
    maxDepth: job.maxDepth,
    maxPages: job.maxPagesPerDomain,
    timeoutMs: env.CRAWLER_REQUEST_TIMEOUT_MS,
    maxHtmlBytes: env.CRAWLER_MAX_HTML_BYTES,
    delayMs: env.CRAWLER_DELAY_MS,
    browserFallback: env.CRAWLER_BROWSER_FALLBACK,
    defaultCountry: (country as CountryCode | null) ?? null,
    // One request at a time per platform across all workers (Shopify throttles per IP, not per store).
    platformGate: (platform) => waitForSourceSlot(`platform:${platform}`, 2_500, 15 * 60_000),
  };
}

const onDomain = (email: string, domain: string | null) => {
  if (!domain) return false;
  const d = email.split("@")[1];
  return d === domain || d.endsWith(`.${domain}`) || domain.endsWith(`.${d}`);
};

/** Picks the best email: valid status first, then the business's own domain, then role inbox. */
export function choosePrimaryEmail(candidates: EmailValidation[], domain: string | null): EmailValidation | null {
  const usable = candidates.filter((c) => c.status !== "INVALID" && c.status !== "DISPOSABLE");
  const roleOrder = ["INFO", "CONTACT", "SALES", "GENERAL", "SUPPORT", "MARKETING", "OTHER", "PERSONAL"];
  return (
    [...usable].sort(
      (a, b) =>
        EMAIL_STATUS_RANK[b.status] - EMAIL_STATUS_RANK[a.status] ||
        Number(onDomain(b.email, domain)) - Number(onDomain(a.email, domain)) ||
        roleOrder.indexOf(a.type) - roleOrder.indexOf(b.type)
    )[0] ?? null
  );
}

async function persistCrawl(lead: BusinessLead, job: Job | null, result: CrawlResult, validations: Map<string, EmailValidation>, assessment: EmailAssessment | null) {
  const [crawl] = await db
    .insert(websiteCrawls)
    .values({
      businessLeadId: lead.id,
      discoveryJobId: job?.id ?? null,
      domain: lead.domain ?? result.domain ?? "unknown",
      startUrl: lead.website!,
      status: result.status,
      pagesCrawled: result.pages.length,
      pages: result.pages,
      extracted: {
        emails: result.emails,
        phones: result.phones,
        social: result.social,
        businessName: result.businessName,
        title: result.title,
        description: result.description,
        address: result.address,
        contactPageUrl: result.contactPageUrl,
        aboutPageUrl: result.aboutPageUrl,
        canonicalUrls: result.canonicalUrls,
        externalLinks: result.externalLinks ?? [],
        whatsapp: result.whatsapp ?? [],
        finalUrl: result.finalUrl,
        structuredCountries: result.structuredCountries ?? [],
        postalAddresses: result.postalAddresses ?? [],
        schemaTypes: result.schemaTypes ?? [],
        // What was filtered out of the extracted emails, and why (kept addresses are in business_contacts).
        emailFilter: assessment
          ? {
              summary: assessment.summary,
              directoryPages: assessment.directoryPages,
              dropped: assessment.dropped.slice(0, 50).map((d) => ({ email: d.email, category: d.category, reason: d.reason, sourcePage: d.sourcePage })),
              droppedCount: assessment.dropped.length,
            }
          : null,
      },
      error: result.error ?? null,
      completedAt: new Date(),
    })
    .returning({ id: websiteCrawls.id });

  const now = new Date();
  const rows = [
    ...result.emails.map((e) => {
      const v = validations.get(e.email);
      const a = assessment?.kept.find((k) => k.email === e.email);
      return {
        businessLeadId: lead.id,
        crawlId: crawl.id,
        type: "EMAIL",
        value: e.email,
        normalized: e.email,
        sourcePage: e.sourcePage,
        extractionMethod: e.method,
        contactType: v?.type ?? null,
        verificationStatus: v?.status ?? "UNKNOWN",
        validation: v ? ({ ...v.checks, roleBased: v.roleBased, checkedAt: v.checkedAt } as Record<string, unknown>) : null,
        emailCategory: a?.category ?? null,
        evidence: a ? ({ ...a.evidence, reason: a.reason } as Record<string, unknown>) : null,
        lastSeenAt: now,
      };
    }),
    ...result.phones.map((p) => ({
      businessLeadId: lead.id,
      crawlId: crawl.id,
      type: "PHONE",
      value: p.original,
      normalized: p.e164,
      sourcePage: p.sourcePage,
      extractionMethod: p.method,
      contactType: null,
      verificationStatus: "FORMAT_VALID",
      validation: { country: p.country ?? null, callingCode: p.callingCode ?? null } as Record<string, unknown>,
      lastSeenAt: now,
    })),
    ...(result.whatsapp ?? []).map((w) => ({
      businessLeadId: lead.id,
      crawlId: crawl.id,
      type: "WHATSAPP",
      value: w.href,
      normalized: w.e164,
      sourcePage: w.sourcePage,
      extractionMethod: "click_to_chat_link",
      contactType: null,
      // Published by the business as a WhatsApp link; consent to be messaged is a separate question.
      verificationStatus: "PUBLISHED_LINK",
      validation: null,
      lastSeenAt: now,
    })),
    ...Object.entries(result.social).map(([network, url]) => ({
      businessLeadId: lead.id,
      crawlId: crawl.id,
      type: "SOCIAL",
      value: url!,
      normalized: `${network}:${url}`,
      sourcePage: result.finalUrl,
      extractionMethod: "link",
      contactType: network,
      verificationStatus: "UNVERIFIED",
      validation: null,
      lastSeenAt: now,
    })),
  ];
  for (const row of rows) {
    await db
      .insert(businessContacts)
      .values(row)
      .onConflictDoUpdate({
        target: [businessContacts.businessLeadId, businessContacts.type, businessContacts.normalized],
        set: {
          lastSeenAt: now,
          crawlId: crawl.id,
          verificationStatus: row.verificationStatus,
          validation: row.validation,
          ...("emailCategory" in row ? { emailCategory: row.emailCategory, evidence: row.evidence } : {}),
        },
      });
  }
}

/** Re-checks a lead against others now that it has email/phone/social; flags or merges. */
async function resolveDuplicates(leadId: string) {
  const [lead] = await db.select().from(businessLeads).where(eq(businessLeads.id, leadId));
  if (!lead || lead.duplicateOfId) return;
  const conds = [
    lead.phone ? eq(businessLeads.phone, lead.phone) : undefined,
    lead.email && !isFreeMail(lead.email) ? eq(businessLeads.email, lead.email) : undefined,
    lead.city ? and(eq(businessLeads.normalizedName, lead.normalizedName), sql`lower(${businessLeads.city}) = ${lead.city.toLowerCase()}`) : undefined,
  ].filter(Boolean);
  if (conds.length === 0) return;
  const others = await db
    .select()
    .from(businessLeads)
    .where(and(ne(businessLeads.id, lead.id), isNull(businessLeads.duplicateOfId), or(...(conds as any[]))))
    .limit(10);
  for (const other of others) {
    const m = scoreBusinessMatch(lead, other);
    if (m.confidence === "LOW") continue;
    const [older, newer] = lead.createdAt <= other.createdAt ? [lead, other] : [other, lead];
    await db.transaction(async (tx) => {
      const ids = [older.id, newer.id].sort();
      await tx.execute(sql`select id from business_leads where id in (${ids[0]}, ${ids[1]}) order by id for update`);
      const [n] = await tx.select().from(businessLeads).where(eq(businessLeads.id, newer.id));
      if (!n || n.duplicateOfId) return;
      const inserted = await tx
        .insert(businessLeadMatches)
        .values({ businessLeadId: newer.id, matchedBusinessLeadId: older.id, score: m.score, signals: m.signals, decision: m.confidence === "HIGH" ? "MERGED" : "FLAGGED" })
        .onConflictDoNothing()
        .returning({ id: businessLeadMatches.id });
      if (inserted.length === 0 || m.confidence !== "HIGH") return;
      // HIGH: the newer record points at the older one; source history moves too.
      await tx.update(businessLeads).set({ duplicateOfId: older.id, updatedAt: new Date() }).where(eq(businessLeads.id, newer.id));
      await tx.update(discoveryResults).set({ businessLeadId: older.id, outcome: "MERGED", matchScore: m.score }).where(eq(discoveryResults.businessLeadId, newer.id));
    });
  }
}

/** Score + confidence from stored facts (also used after imports/edits). */
export async function rescoreLead(leadId: string, job: Pick<Job, "industry" | "category" | "keywords" | "locations"> | null) {
  const [lead] = await db.select().from(businessLeads).where(eq(businessLeads.id, leadId));
  if (!lead) return;
  const sources = await db.selectDistinct({ sourceId: discoveryResults.sourceId }).from(discoveryResults).where(eq(discoveryResults.businessLeadId, leadId));
  let reliability = 0;
  for (const s of sources) {
    const a = await getAdapter(s.sourceId);
    reliability = Math.max(reliability, a?.adapter.getSourceMetadata().reliability ?? 0.5);
  }
  const [{ own }] = await db
    .select({ own: sql<number>`count(*)::int` })
    .from(businessContacts)
    .where(and(eq(businessContacts.businessLeadId, leadId), inArray(businessContacts.type, ["EMAIL", "PHONE"]), sql`${businessContacts.crawlId} is not null`));
  const ownEvidence = own > 0;
  const terms = job ? [job.industry, job.category, ...job.keywords].filter((t): t is string => Boolean(t)) : [lead.industry, lead.category].filter((t): t is string => Boolean(t));
  const { score, quality, breakdown } = computeLeadScore(
    {
      crawlStatus: lead.crawlStatus,
      website: lead.website,
      email: lead.email,
      emailStatus: lead.emailStatus,
      phone: lead.phone,
      contactPageUrl: lead.contactPageUrl,
      ownSiteContactEvidence: ownEvidence,
      industryText: [lead.category, lead.industry, lead.description, lead.companyName].filter(Boolean).join(" "),
      city: lead.city,
      state: lead.state,
      countryCode: lead.countryCode,
      sourceReliability: reliability || 0.5,
      lastVerifiedAt: lead.lastVerifiedAt,
    },
    { terms, locations: job?.locations ?? [] }
  );
  const confidence = computeConfidence({ sourceCount: sources.length, crawled: lead.crawlStatus === "CRAWLED", ownSiteContactEvidence: ownEvidence, hasDomain: Boolean(lead.domain) });
  await db
    .update(businessLeads)
    .set({ leadScore: env.LEAD_SCORING_ENABLED ? score : null, quality: env.LEAD_SCORING_ENABLED ? quality : null, scoreBreakdown: env.LEAD_SCORING_ENABLED ? breakdown : null, confidence, updatedAt: new Date() })
    .where(eq(businessLeads.id, leadId));
}

/**
 * Crawl + extract + validate + enrich + dedupe + score one Lead Database
 * record. Idempotent: a lead that is no longer PENDING is only re-scored.
 */
export async function enrichBusinessLead(leadId: string, job: Job | null, opts: EnrichOptions = {}): Promise<"CRAWLED" | "FAILED" | "SKIPPED" | "ALREADY_DONE"> {
  const [lead] = await db.select().from(businessLeads).where(eq(businessLeads.id, leadId));
  if (!lead) return "SKIPPED";
  if (lead.crawlStatus !== "PENDING") {
    await rescoreLead(leadId, job);
    return "ALREADY_DONE";
  }
  if (!lead.website || !lead.domain) {
    await db.update(businessLeads).set({ crawlStatus: "SKIPPED", crawlError: "no website", updatedAt: new Date() }).where(eq(businessLeads.id, leadId));
    await rescoreLead(leadId, job);
    return "SKIPPED";
  }
  const options = job?.options ?? {};
  const want = (k: keyof NonNullable<Job["options"]>) => options[k] !== false;
  const cfg = crawlConfig(job ?? { maxDepth: env.CRAWLER_MAX_DEPTH, maxPagesPerDomain: env.CRAWLER_MAX_PAGES_PER_DOMAIN }, lead.countryCode);
  // "Discover contact pages" off: the home page only.
  if (!want("discoverContactPages")) cfg.maxDepth = 0;
  const ttl = cfg.maxPages * (cfg.timeoutMs + cfg.delayMs) + 60_000;
  const crawl = opts.crawl ?? crawlWebsite;

  const result = await withDomainLock(lead.domain, ttl, () => crawl(lead.website!, cfg));
  // The site asked us to slow down (429) or is temporarily unavailable (503): come back later instead of
  // recording a failure. Waits grow 10 → 20 → 40 min per domain; after that the failure is recorded.
  if (result.status === "FAILED" && /HTTP (429|503)\b/.test(result.error ?? "")) {
    const n = await redis.incr(`discovery:slowdown:${lead.domain}`);
    await redis.expire(`discovery:slowdown:${lead.domain}`, 6 * 3600);
    if (n <= SLOWDOWN_WAITS) throw new SiteSlowDownError(SLOWDOWN_BASE_MS * 2 ** (n - 1), `${lead.domain} answered ${result.error}`);
    result.error = `${result.error} (still after ${SLOWDOWN_WAITS} waits)`;
  }
  const ok = result.status === "COMPLETED";
  // Custom Crawler extraction toggles: anything switched off is dropped before it is stored.
  if (!want("extractEmails")) result.emails = [];
  if (!want("extractPhones")) {
    result.phones = [];
    result.primaryPhone = null;
    result.whatsapp = [];
  }
  if (!want("extractSocial")) result.social = {};
  // Keep only emails that belong to the business: its own domain (or declared in its structured data),
  // not other organisations' addresses or a staff directory's personal list.
  let assessment: EmailAssessment | null = null;
  if (result.emails.length > 0) {
    assessment = assessEmails(result.emails, [lead.domain, result.domain], result.businessName ?? lead.companyName);
    const kept = new Set(assessment.kept.map((k) => k.email));
    result.emails = result.emails.filter((e) => kept.has(e.email));
    if (result.primaryEmail && !kept.has(result.primaryEmail)) result.primaryEmail = assessment.kept[0]?.email ?? null;
  }
  if (!want("extractBusinessInfo")) {
    result.description = null;
    result.address = null;
  }

  // Validate every extracted email (never SMTP).
  const validations = new Map<string, EmailValidation>();
  const resolver = opts.resolver ?? systemResolver;
  const toValidate = [...new Set([...result.emails.map((e) => e.email), ...(lead.email ? [lead.email] : [])])];
  for (const email of toValidate) {
    validations.set(
      email,
      env.EMAIL_VALIDATION_ENABLED
        ? await validateEmail(email, resolver)
        : { email, status: "UNKNOWN", type: "OTHER", roleBased: false, checks: { syntax: true, disposable: false, domainResolves: null, mx: null }, checkedAt: new Date().toISOString() }
    );
  }
  await persistCrawl(lead, job, result, validations, assessment);

  // Primary email: replace the current one only with a strictly better one.
  const best = choosePrimaryEmail([...validations.values()], lead.domain);
  const current = lead.email ? validations.get(lead.email) : undefined;
  const update: Partial<typeof businessLeads.$inferInsert> = {
    crawlStatus: ok ? "CRAWLED" : "FAILED",
    crawlError: ok ? null : (result.error ?? result.status),
    lastCrawledAt: new Date(),
    updatedAt: new Date(),
  };
  if (best && (!current || EMAIL_STATUS_RANK[best.status] > EMAIL_STATUS_RANK[current.status])) {
    update.email = best.email;
    update.emailType = best.type;
    update.emailStatus = best.status as EmailStatus;
    update.emailRoleBased = best.roleBased;
  } else if (current) {
    update.emailType = current.type;
    update.emailStatus = current.status;
    update.emailRoleBased = current.roleBased;
  }
  if (!lead.phone && result.primaryPhone) {
    const p = result.phones.find((x) => x.e164 === result.primaryPhone);
    update.phone = result.primaryPhone;
    update.phoneRaw = p?.original ?? null;
    update.phoneCountry = p?.country ?? null;
  }
  const social = { ...Object.fromEntries(Object.entries(result.social).filter(([, v]) => Boolean(v))), ...(lead.social ?? {}) } as Record<string, string>;
  update.social = social;
  const wa = (result.whatsapp ?? [])[0];
  if (!lead.whatsapp && wa) {
    update.whatsapp = wa.e164;
    update.whatsappSource = wa.sourcePage;
  }
  if (!lead.contactPageUrl && result.contactPageUrl) update.contactPageUrl = result.contactPageUrl;
  if (!lead.aboutPageUrl && result.aboutPageUrl) update.aboutPageUrl = result.aboutPageUrl;
  if (!lead.description && result.description) update.description = result.description.slice(0, 1000);
  if (!lead.address && result.address?.street) update.address = result.address.street;
  if (!lead.city && result.address?.city) update.city = result.address.city;
  if (!lead.state && result.address?.state) update.state = result.address.state;
  if (!lead.postalCode && result.address?.postalCode) update.postalCode = result.address.postalCode;
  if (!lead.industry && result.industryHints.length) update.industry = result.industryHints[0];
  if (ok && result.textSample) update.siteText = result.textSample.slice(0, 20_000);
  // The crawl re-confirms contact data seen on the business's own site.
  if (ok && (result.emails.length > 0 || result.phones.length > 0)) update.lastVerifiedAt = new Date();
  // A name guessed from a domain/title is replaced by the site's own name.
  if (result.businessName && (lead.companyName === lead.domain || (await nameWasGuessed(leadId)))) {
    update.companyName = result.businessName;
    update.normalizedName = normalizedName(result.businessName);
  }
  await db.update(businessLeads).set(update).where(eq(businessLeads.id, leadId));

  // Optional social enrichment (official API only).
  if (social.instagram) {
    try {
      const ig = await getAdapter("instagram_business");
      if (ig?.enabled && (await ig.adapter.validateAvailability(sourceContext(ig.config))).available && ig.adapter.fetchDetails) {
        await waitForSourceSlot("instagram_business", ig.adapter.getSourceMetadata().minIntervalMs);
        const [fresh] = await db.select().from(businessLeads).where(eq(businessLeads.id, leadId));
        const details = await ig.adapter.fetchDetails({ externalId: leadId, companyName: fresh.companyName, website: fresh.website, description: fresh.description, social }, sourceContext(ig.config));
        if (details) {
          await db
            .update(businessLeads)
            .set({ description: fresh.description ?? details.description ?? null, updatedAt: new Date() })
            .where(eq(businessLeads.id, leadId));
        }
      }
    } catch (err) {
      log.warn({ leadId, err: (err as Error).message }, "instagram enrichment failed");
    }
  }

  if (ok && options.aiClassification && result.textSample) {
    try {
      const classification = await classifyBusiness({ companyName: update.companyName ?? lead.companyName, siteText: result.textSample, description: update.description ?? lead.description });
      if (classification) await db.update(businessLeads).set({ aiClassification: classification as unknown as Record<string, unknown>, updatedAt: new Date() }).where(eq(businessLeads.id, leadId));
    } catch (err) {
      log.warn({ leadId, err: (err as Error).message }, "AI classification failed (lead kept without it)");
    }
  }

  try {
    await resolveDuplicates(leadId);
  } catch (err) {
    log.error({ leadId, err: (err as Error).message }, "duplicate resolution failed");
  }
  await rescoreLead(leadId, job);
  log.info({ leadId, domain: lead.domain, status: result.status, pages: result.pages.length, emails: result.emails.length }, "business lead enriched");
  return ok ? "CRAWLED" : "FAILED";
}

async function nameWasGuessed(leadId: string): Promise<boolean> {
  const rows = await db
    .select({ record: discoveryResults.record })
    .from(discoveryResults)
    .where(eq(discoveryResults.businessLeadId, leadId))
    .orderBy(desc(discoveryResults.createdAt))
    .limit(20);
  return rows.length > 0 && rows.every((r) => (r.record as { nameIsGuess?: boolean }).nameIsGuess === true);
}
