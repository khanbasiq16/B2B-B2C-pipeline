import { and, desc, eq } from "drizzle-orm";
import { db } from "../../../db/client";
import { businessContacts, businessLeads, discoveryJobs, discoveryResults, websiteCrawls } from "../../../db/schema";
import { logJobEvent } from "../jobEvents";
import { getAdapter } from "../sources/registry";
import type { NormalizedBusiness, SearchMeta } from "../sources/types";
import { classifyBusinessEvidence, type BusinessEvidence, type Classification } from "./classifier";
import { contactQualityScore, emailCategoryOf, type EmailCategory } from "./contacts";
import { isFreeMail } from "../../discovery/identity/matching";
import { countryLabel, decideCountry, type CountryDecision } from "./country";
import { DEFAULT_QUALIFICATION, describeBusinessTypes, qualifyLead, type QualificationDecision, type QualificationSettings } from "./qualification";
import { categoriesNamedIn, taxonomyFor, type IndustryTaxonomy } from "./taxonomy";

type Job = typeof discoveryJobs.$inferSelect;
type Lead = typeof businessLeads.$inferSelect;

/** Sources that report a real category of their own (map tags, directory sections), unlike keyword search. */
const SOURCES_WITH_OWN_CATEGORY = new Set(["overpass", "directory"]);

export function settingsForJob(job: Pick<Job, "minRelevance" | "options"> & Partial<Pick<Job, "keywords" | "category" | "industry">>): QualificationSettings {
  const q = job.options?.qualification ?? {};
  const tax = job.keywords ? jobTaxonomy({ keywords: job.keywords, category: job.category ?? null, industry: job.industry ?? null }) : null;
  const named = job.keywords ? categoriesNamedIn([...job.keywords, job.category ?? ""], tax && !tax.id.startsWith("generic:") ? tax : null) : [];
  const min = q.minIndustryRelevance ?? DEFAULT_QUALIFICATION.minIndustryRelevance;
  return {
    businessTypes: q.businessTypes?.length ? q.businessTypes : DEFAULT_QUALIFICATION.businessTypes,
    minIndustryRelevance: min,
    // The job's "min relevance" is the floor below which results are rejected outright.
    reviewFloor: Math.min(job.minRelevance > 0 ? job.minRelevance : DEFAULT_QUALIFICATION.reviewFloor, min),
    minBusinessTypeConfidence: q.minBusinessTypeConfidence ?? DEFAULT_QUALIFICATION.minBusinessTypeConfidence,
    countryRequirement: q.countryRequirement ?? DEFAULT_QUALIFICATION.countryRequirement,
    typeRequired: Boolean(q.businessTypes?.length) || named.length > 0,
  };
}

export function jobTaxonomy(job: Pick<Job, "keywords" | "category" | "industry">): IndustryTaxonomy {
  return taxonomyFor({ keywords: job.keywords, category: job.category, industry: job.industry });
}

function wantedCountry(job: Pick<Job, "locations">): string | null {
  return job.locations.find((l) => l.countryCode)?.countryCode?.toUpperCase() ?? null;
}

/** Evidence from a search record alone (before any crawl). */
export function evidenceFromSearch(nb: NormalizedBusiness, domain: string | null): BusinessEvidence {
  const m = nb.searchMeta;
  return {
    name: nb.nameIsGuess ? null : nb.companyName,
    domain,
    sourceDescription: m?.description ?? (m ? null : nb.description ?? null),
    sourceSnippet: m?.snippet ?? (m ? null : null),
    searchTitle: m?.source !== "open_knowledge" ? m?.title ?? (nb.nameIsGuess ? nb.companyName : null) : null,
    instanceOf: m?.instanceOf ?? [],
    industries: m?.industries ?? [],
    sourceCategory: null,
  };
}

export interface PrequalResult {
  /** Rejection reason, or null to keep (crawl) the candidate. */
  reject: string | null;
  classification: Classification;
  /** One line for the live log. */
  summary: string;
}

/**
 * Search-result pre-qualification: decides from the title, snippet, encyclopedic
 * class and domain whether a candidate is worth crawling. Only obvious
 * mismatches are rejected; uncertain candidates are crawled and decided later.
 */
export function prequalifyCandidate(job: Pick<Job, "keywords" | "category" | "industry" | "minRelevance" | "options" | "locations">, nb: NormalizedBusiness, domain: string | null): PrequalResult {
  const tax = jobTaxonomy(job);
  const settings = settingsForJob(job);
  const ev = evidenceFromSearch(nb, domain);
  const c = classifyBusinessEvidence(tax, ev);
  const hasMetadata = Boolean(ev.sourceDescription || ev.sourceSnippet || (ev.instanceOf?.length ?? 0) > 0 || ev.searchTitle);
  const found = nb.searchMeta ? ` · found via "${nb.searchMeta.query}"${nb.searchMeta.rank ? ` (#${nb.searchMeta.rank})` : ""}` : "";
  const summary = `${domain ?? nb.companyName}: ${c.label} — industry ${c.industryRelevance}/100, type ${c.businessTypeConfidence}/100${found}`;
  let reject: string | null = null;
  if (c.category === "UNRELATED" && c.unrelatedKind !== "OTHER_INDUSTRY" && c.businessTypeConfidence >= 70) {
    reject = `${c.label}, unrelated to ${tax.label.toLowerCase()} (${c.negative[0]?.replace(/^[^:]+:\s*/, "") ?? "search metadata"})`;
  } else if (hasMetadata && !c.adjacentOnly && c.industryRelevance < settings.reviewFloor && c.unrelatedKind === "OTHER_INDUSTRY" && (ev.sourceDescription || (ev.instanceOf?.length ?? 0) > 0)) {
    // An encyclopedic description that never mentions the industry (a polymer brand, a pet-sitting app): not worth a crawl.
    reject = `no ${tax.label.toLowerCase()} evidence in its description ("${ev.sourceDescription ?? ev.instanceOf?.join(", ")}")`;
  } else if (c.category !== "UNRELATED" && c.industryRelevance >= settings.minIndustryRelevance && c.businessTypeConfidence >= 80 && !settings.businessTypes.includes(c.category as never)) {
    reject = `${c.label} — the job wants ${describeBusinessTypes(settings.businessTypes, tax)}`;
  }
  return { reject, classification: c, summary };
}

async function searchMetaFor(leadId: string): Promise<{ meta: SearchMeta | null; sources: string[]; record: NormalizedBusiness | null }> {
  const rows = await db
    .select({ record: discoveryResults.record, sourceId: discoveryResults.sourceId })
    .from(discoveryResults)
    .where(eq(discoveryResults.businessLeadId, leadId))
    .orderBy(desc(discoveryResults.createdAt))
    .limit(20);
  const sources = [...new Set(rows.map((r) => r.sourceId))];
  // Richest metadata wins: encyclopedic records carry class and industry.
  const withMeta = rows
    .map((r) => ({ nb: r.record as unknown as NormalizedBusiness, sourceId: r.sourceId }))
    .filter((r) => r.nb?.searchMeta)
    .sort((a, b) => Number(Boolean(b.nb.searchMeta?.instanceOf?.length)) - Number(Boolean(a.nb.searchMeta?.instanceOf?.length)));
  // Without search metadata (records stored before it existed): the record that describes the business.
  const described = rows.map((r) => r.record as unknown as NormalizedBusiness).find((nb) => nb?.description && !nb.nameIsGuess);
  const first = withMeta[0]?.nb ?? described ?? (rows[0]?.record as unknown as NormalizedBusiness | undefined) ?? null;
  return { meta: withMeta[0]?.nb.searchMeta ?? null, sources, record: first };
}

function legacyCategory(email: string, domain: string | null): EmailCategory {
  const [local, d = ""] = email.toLowerCase().split("@");
  if (isFreeMail(email)) return "FREEMAIL";
  const reg = (h: string) => h.replace(/^www\./, "").split(".").slice(-2).join(".");
  if (domain && reg(d) !== reg(domain)) return "EXTERNAL";
  return emailCategoryOf(local);
}

export interface LeadEvidence {
  evidence: BusinessEvidence;
  country: CountryDecision;
  emails: { category: EmailCategory }[];
  phones: number;
  sourceReliability: number;
  meta: SearchMeta | null;
}

/** Everything known about a lead, gathered for classification. */
export async function gatherLeadEvidence(lead: Lead, job: Pick<Job, "locations" | "category" | "industry">): Promise<LeadEvidence> {
  const { meta, sources, record } = await searchMetaFor(lead.id);
  const [crawl] = await db
    .select({ extracted: websiteCrawls.extracted })
    .from(websiteCrawls)
    .where(eq(websiteCrawls.businessLeadId, lead.id))
    .orderBy(desc(websiteCrawls.startedAt))
    .limit(1);
  const x = (crawl?.extracted ?? {}) as {
    title?: string | null;
    description?: string | null;
    schemaTypes?: string[];
    structuredCountries?: string[];
    postalAddresses?: { country: string; text: string }[];
    address?: { country?: string } | null;
  };
  const contacts = await db
    .select({ type: businessContacts.type, value: businessContacts.normalized, emailCategory: businessContacts.emailCategory, validation: businessContacts.validation, crawlId: businessContacts.crawlId })
    .from(businessContacts)
    .where(eq(businessContacts.businessLeadId, lead.id));
  const emails = contacts
    .filter((c) => c.type === "EMAIL")
    // Contacts stored before categories existed: categorised now from the address and the lead's domain.
    .map((c) => ({ category: (c.emailCategory as EmailCategory | null) ?? legacyCategory(c.value, lead.domain) }));
  if (emails.length === 0 && lead.email) emails.push({ category: "GENERAL" });
  const phoneCountries = contacts
    .filter((c) => c.type === "PHONE")
    .map((c) => (c.validation as { country?: string | null } | null)?.country ?? null)
    .filter((c): c is string => Boolean(c));
  if (lead.phoneCountry && !phoneCountries.includes(lead.phoneCountry)) phoneCountries.push(lead.phoneCountry);
  const phones = contacts.filter((c) => c.type === "PHONE").length || (lead.phone ? 1 : 0);

  // A category only counts when a source assigned it itself; keyword sources used to copy the job's category onto every result.
  const ownCategory = lead.category && ![job.category, job.industry].includes(lead.category) && sources.some((s) => SOURCES_WITH_OWN_CATEGORY.has(s)) ? lead.category : null;
  const evidence: BusinessEvidence = {
    name: lead.companyName,
    domain: lead.domain,
    sourceDescription: meta?.description ?? (meta ? null : record?.description ?? null),
    sourceSnippet: meta?.snippet ?? null,
    searchTitle: meta && meta.source !== "open_knowledge" ? meta.title ?? null : null,
    instanceOf: meta?.instanceOf ?? [],
    industries: meta?.industries ?? [],
    sourceCategory: ownCategory,
    title: x.title ?? null,
    metaDescription: x.description ?? null,
    schemaTypes: x.schemaTypes ?? [],
    siteText: lead.siteText,
  };

  // Source countries: encyclopedic HQ/country, or a map/directory source's own address — never the searched location.
  // Records from before search metadata existed: Wikidata's country/HQ was stored as the record's countryCode.
  const legacyEncyclopedic = !meta && record?.externalId?.startsWith("wikidata:") && record.countryCode ? [record.countryCode] : null;
  const sourceCountries = meta?.sourceCountries ?? legacyEncyclopedic ?? (sources.some((s) => SOURCES_WITH_OWN_CATEGORY.has(s)) && lead.countryCode ? [lead.countryCode] : []);
  const structured = [...(x.structuredCountries ?? []), ...(x.address?.country ? [x.address.country] : [])];
  const country = decideCountry({
    wanted: wantedCountry(job as Pick<Job, "locations">),
    sourceCountries,
    structuredCountries: structured,
    postalCountries: x.postalAddresses ?? [],
    phoneCountries,
    domain: lead.domain,
    text: lead.siteText,
  });

  let reliability = 0;
  for (const s of sources) {
    const a = await getAdapter(s);
    reliability = Math.max(reliability, a?.adapter.getSourceMetadata().reliability ?? 0.5);
  }
  return { evidence, country, emails, phones, sourceReliability: reliability || 0.5, meta };
}

export interface LeadQualification {
  classification: Classification;
  country: CountryDecision;
  decision: QualificationDecision;
  contactSummary: string;
}

function contactSummary(emails: { category: EmailCategory }[], phones: number): string {
  const business = emails.filter((e) => ["GENERAL", "SALES", "SUPPORT"].includes(e.category)).length;
  const other = emails.length - business;
  const parts: string[] = [];
  parts.push(business ? `${business} business email(s)` : "no business email");
  if (other) parts.push(`${other} other email(s)`);
  parts.push(phones ? `${phones} phone(s)` : "no phone");
  return parts.join(", ");
}

/** Classifies and qualifies one lead for one job; saves the decision on the job's result rows and logs it. */
export async function qualifyLeadForJob(job: Job, leadId: string, opts: { log?: boolean } = {}): Promise<LeadQualification | null> {
  const [lead] = await db.select().from(businessLeads).where(eq(businessLeads.id, leadId));
  if (!lead) return null;
  const tax = jobTaxonomy(job);
  const settings = settingsForJob(job);
  const g = await gatherLeadEvidence(lead, job);
  const classification = classifyBusinessEvidence(tax, g.evidence);
  const business = g.emails.filter((e) => ["GENERAL", "SALES", "SUPPORT"].includes(e.category)).length;
  const decision = qualifyLead({
    classification,
    country: g.country,
    crawlStatus: lead.crawlStatus,
    contacts: {
      businessEmails: business,
      otherEmails: g.emails.length - business,
      phones: g.phones,
      contactQuality: contactQualityScore({ emails: g.emails, phones: g.phones, contactPage: Boolean(lead.contactPageUrl), whatsapp: Boolean(lead.whatsapp) }),
    },
    sourceReliability: g.sourceReliability,
    settings,
    taxonomy: tax,
    hasSourceDescription: Boolean(g.evidence.sourceDescription || g.evidence.sourceSnippet || g.evidence.instanceOf?.length || g.evidence.searchTitle),
  });
  const contacts = contactSummary(g.emails, g.phones);
  const detail = {
    decision: decision.decision,
    status: decision.status,
    scores: decision.scores,
    reasons: decision.reasons,
    classification: {
      taxonomy: classification.taxonomyId,
      industry: classification.industry,
      category: classification.category,
      label: classification.label,
      subtypes: classification.subtypes,
      basis: classification.basis,
      positive: classification.positive,
      negative: classification.negative,
      categoryPoints: classification.categoryPoints,
    },
    country: { status: g.country.status, confidence: g.country.confidence, summary: g.country.summary, signals: g.country.signals.slice(0, 12) },
    contacts,
    search: g.meta ? { source: g.meta.source, query: g.meta.query, rank: g.meta.rank, title: g.meta.title, url: g.meta.url } : null,
    settings,
    decidedAt: new Date().toISOString(),
  };
  // Kept on the legacy columns too: relevance = industry relevance, reasons = the decision's explanation.
  await db
    .update(discoveryResults)
    .set({
      relevance: classification.industryRelevance,
      relevanceReasons: [decision.decision, ...decision.reasons],
      leadStatus: decision.status,
      businessCategory: classification.category,
      businessLabel: classification.label,
      industry: classification.industry,
      businessTypeConfidence: classification.businessTypeConfidence,
      countryStatus: g.country.wanted ? g.country.status : null,
      countryConfidence: g.country.wanted ? g.country.confidence : null,
      contactQuality: decision.scores.contactQuality,
      sourceReliability: decision.scores.sourceReliability,
      qualification: detail as unknown as Record<string, unknown>,
    })
    .where(and(eq(discoveryResults.jobId, job.id), eq(discoveryResults.businessLeadId, leadId)));
  await db
    .update(businessLeads)
    .set({
      classification: {
        industry: classification.industry,
        category: classification.category,
        label: classification.label,
        subtypes: classification.subtypes,
        industryRelevance: classification.industryRelevance,
        businessTypeConfidence: classification.businessTypeConfidence,
        country: { status: g.country.status, summary: g.country.summary },
        forJob: job.id,
        decidedAt: detail.decidedAt,
      },
    })
    .where(eq(businessLeads.id, leadId));

  if (opts.log !== false && job.minRelevance >= 0) {
    const site = lead.domain ?? lead.companyName;
    const via = g.meta ? ` · found via "${g.meta.query}"${g.meta.rank ? ` (#${g.meta.rank})` : ""}` : "";
    await logJobEvent(
      job.id,
      "info",
      "classify",
      `${site} — Industry: ${classification.industry} (${classification.industryRelevance}/100) · Type: ${classification.label} (${classification.businessTypeConfidence}/100) · Country: ${g.country.wanted ? g.country.summary : "not requested"} · Contact: ${contacts}${via}`,
      { leadId, scores: decision.scores, category: classification.category, countryStatus: g.country.status }
    );
    const level = decision.status === "QUALIFIED" || decision.status === "PARTIALLY_ENRICHED" ? "success" : decision.status === "REJECTED" ? "info" : "warning";
    await logJobEvent(job.id, level, "qualify", `${decision.status.replace("_", " ")} ${site}: ${decision.decision}`, { leadId, status: decision.status });
  }
  if (job.campaignId) {
    // Lazy import: campaignDiscovery pulls in the campaign orchestrator.
    const { addDiscoveredLeadToCampaign } = await import("../campaignDiscovery");
    await addDiscoveredLeadToCampaign(job, leadId, decision.status);
  }
  return { classification, country: g.country, decision, contactSummary: contacts };
}

/** Re-runs qualification for every lead of a job from stored data (no crawling). */
export async function requalifyJob(job: Job): Promise<Record<string, number>> {
  const rows = await db
    .selectDistinct({ id: discoveryResults.businessLeadId })
    .from(discoveryResults)
    .where(and(eq(discoveryResults.jobId, job.id)));
  const counts: Record<string, number> = {};
  for (const r of rows) {
    if (!r.id) continue;
    const q = await qualifyLeadForJob(job, r.id, { log: false });
    if (q) counts[q.decision.status] = (counts[q.decision.status] ?? 0) + 1;
  }
  await logJobEvent(job.id, "info", "qualify", `Re-checked ${rows.length} lead(s) with the current classifier: ${Object.entries(counts).map(([k, v]) => `${v} ${k.toLowerCase().replace("_", " ")}`).join(", ") || "none"}`, counts);
  return counts;
}

export { countryLabel };
