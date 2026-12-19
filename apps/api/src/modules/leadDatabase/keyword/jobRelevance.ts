import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "../../../db/client";
import { businessContacts, businessLeads, discoveryJobs, discoveryResults, websiteCrawls } from "../../../db/schema";
import { normalizeDomain } from "../../../lib/cleaning";
import { isDirectoryDomain } from "../../discovery/search/directories";
import { logJobEvent } from "../jobEvents";
import { precheckCandidate, relevanceProfile, scoreRelevance, type RelevanceResult } from "./relevance";
import { stem } from "./queryExpansion";

type Job = typeof discoveryJobs.$inferSelect;

export const LINK_GRAPH_SOURCE = "link_graph";
const MAX_LINKS_PER_LEAD = 10;
const MAX_LINK_LEADS_PER_JOB = 60;
/** A site must be at least this relevant before its outbound links are followed. */
const LINK_SOURCE_MIN_RELEVANCE = 55;

/** Same registrable site: shop.acme.com vs acme.com. */
function sameSite(a: string, b: string): boolean {
  if (!a || !b) return false;
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

/** Scores one lead against one job from stored data (site text, contacts) and saves it on the job's results. */
export async function applyRelevance(job: Job, businessLeadId: string): Promise<RelevanceResult | null> {
  const [lead] = await db.select().from(businessLeads).where(eq(businessLeads.id, businessLeadId));
  if (!lead) return null;
  const contacts = await db.select({ type: businessContacts.type }).from(businessContacts).where(eq(businessContacts.businessLeadId, businessLeadId));
  const profile = relevanceProfile(job);
  const r = scoreRelevance(profile, {
    name: lead.companyName,
    domain: lead.domain,
    description: lead.description,
    category: lead.category,
    text: lead.siteText,
    phoneCountry: lead.phoneCountry,
    countryCode: lead.countryCode,
    hasEmail: Boolean(lead.email) || contacts.some((c) => c.type === "EMAIL"),
    hasPhone: Boolean(lead.phone) || contacts.some((c) => c.type === "PHONE"),
    hasContactPage: Boolean(lead.contactPageUrl),
  });
  // A lead that was never crawled has only its name/description: keep the score but say so.
  const reasons = lead.siteText ? r.reasons : [...r.reasons, "website not crawled yet (scored from name/description)"];
  await db
    .update(discoveryResults)
    .set({ relevance: r.score, relevanceReasons: reasons })
    .where(and(eq(discoveryResults.jobId, job.id), eq(discoveryResults.businessLeadId, businessLeadId)));
  if (job.minRelevance > 0) {
    const ok = r.score >= job.minRelevance;
    await logJobEvent(
      job.id,
      ok ? "success" : "info",
      "relevance",
      `${lead.domain ?? lead.companyName}: relevance ${r.score}/100 — ${ok ? "qualified" : `below ${job.minRelevance}, filtered out`} (${reasons.slice(0, 3).join("; ")})`,
      { leadId: businessLeadId, relevance: r.score, breakdown: r.breakdown }
    );
  }
  return { ...r, reasons };
}

/**
 * Link-graph discovery: from a relevant business site, follow outbound links
 * to other businesses whose link text or domain mentions the job's product
 * (suppliers, partners, association members). One hop only — leads found
 * this way never expand further.
 */
export async function expandFromLinks(job: Job, businessLeadId: string, relevance: number, ingest: (website: string, name: string, sourcePage: string, rejectReason: string | null) => Promise<string | null>): Promise<number> {
  if (!job.expandLinks || relevance < Math.max(LINK_SOURCE_MIN_RELEVANCE, job.minRelevance)) return 0;
  const [viaLink] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(discoveryResults)
    .where(and(eq(discoveryResults.jobId, job.id), eq(discoveryResults.businessLeadId, businessLeadId), eq(discoveryResults.sourceId, LINK_GRAPH_SOURCE)));
  if (viaLink.n > 0) return 0; // reached through a link itself: no second hop
  const [count] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(discoveryResults)
    .where(and(eq(discoveryResults.jobId, job.id), eq(discoveryResults.sourceId, LINK_GRAPH_SOURCE)));
  let budget = MAX_LINK_LEADS_PER_JOB - count.n;
  if (budget <= 0) return 0;

  const [crawl] = await db
    .select({ extracted: websiteCrawls.extracted, domain: websiteCrawls.domain })
    .from(websiteCrawls)
    .where(eq(websiteCrawls.businessLeadId, businessLeadId))
    .orderBy(desc(websiteCrawls.startedAt))
    .limit(1);
  const links = ((crawl?.extracted as { externalLinks?: { url: string; text: string; sourcePage: string }[] } | null)?.externalLinks ?? []);
  const profile = relevanceProfile(job);
  const vocab = [...profile.terms, ...profile.related.map(stem)];
  let added = 0;
  for (const l of links) {
    if (added >= MAX_LINKS_PER_LEAD || budget <= 0) break;
    const domain = normalizeDomain(l.url);
    if (!domain || isDirectoryDomain(domain) || sameSite(domain, crawl?.domain ?? "")) continue;
    if (/privacy|cookie|terms|do not sell|accessibility|careers|login|sign in|cart|checkout|unsubscribe/i.test(l.text)) continue;
    const hay = `${l.text} ${domain.replace(/[.-]/g, " ")}`.toLowerCase();
    if (!vocab.some((t) => hay.includes(t))) continue; // only links that talk about the product
    const reject = job.minRelevance > 0 ? precheckCandidate(profile, { domain }) : null;
    const id = await ingest(l.url, l.text && l.text.length >= 3 ? l.text : domain, l.sourcePage, reject);
    if (id) {
      added++;
      budget--;
    }
  }
  if (added) await logJobEvent(job.id, "info", "search", `Link graph: ${added} related site(s) found on ${crawl?.domain}`, { leadId: businessLeadId, added });
  return added;
}
