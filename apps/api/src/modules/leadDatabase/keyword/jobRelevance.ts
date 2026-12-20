import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "../../../db/client";
import { discoveryJobs, discoveryResults, websiteCrawls } from "../../../db/schema";
import { normalizeDomain } from "../../../lib/cleaning";
import { isDirectoryDomain } from "../../discovery/search/directories";
import { logJobEvent } from "../jobEvents";
import { qualifyLeadForJob, jobTaxonomy, prequalifyCandidate } from "../classification/service";
import type { LeadStatus } from "../classification/qualification";

type Job = typeof discoveryJobs.$inferSelect;

export const LINK_GRAPH_SOURCE = "link_graph";
const MAX_LINKS_PER_LEAD = 10;
const MAX_LINK_LEADS_PER_JOB = 60;
/** A site must be at least this relevant before its outbound links are followed. */
const LINK_SOURCE_MIN_RELEVANCE = 60;

/** Same registrable site: shop.acme.com vs acme.com. */
function sameSite(a: string, b: string): boolean {
  if (!a || !b) return false;
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

export interface JobRelevance {
  /** Industry relevance, 0-100. */
  score: number;
  status: LeadStatus;
  reasons: string[];
}

/**
 * Classifies and qualifies one lead for one job (industry relevance, business
 * type, country, contact quality) and saves the decision on the job's results.
 */
export async function applyRelevance(job: Job, businessLeadId: string): Promise<JobRelevance | null> {
  const q = await qualifyLeadForJob(job, businessLeadId);
  if (!q) return null;
  return { score: q.classification.industryRelevance, status: q.decision.status, reasons: q.decision.reasons };
}

/**
 * Link-graph discovery: from a relevant business site, follow outbound links
 * to other businesses whose link text or domain mentions the job's product
 * (suppliers, partners, association members). One hop only — leads found
 * this way never expand further.
 */
export async function expandFromLinks(job: Job, businessLeadId: string, rel: JobRelevance, ingest: (website: string, name: string, sourcePage: string, rejectReason: string | null) => Promise<string | null>): Promise<number> {
  // Only a business that is itself in the industry is a good place to find others.
  if (!job.expandLinks || rel.status === "REJECTED" || rel.score < Math.max(LINK_SOURCE_MIN_RELEVANCE, job.minRelevance)) return 0;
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
  // Industry words only: generic ones ("services", "repair", "commercial") would follow every footer link.
  const tax = jobTaxonomy(job);
  const vocab = tax.core.filter((t) => !t.includes(" ") || t.length >= 8).map((t) => t.toLowerCase());
  let added = 0;
  for (const l of links) {
    if (added >= MAX_LINKS_PER_LEAD || budget <= 0) break;
    const domain = normalizeDomain(l.url);
    if (!domain || isDirectoryDomain(domain) || sameSite(domain, crawl?.domain ?? "")) continue;
    if (/privacy|cookie|terms|do not sell|accessibility|careers|login|sign in|cart|checkout|unsubscribe/i.test(l.text)) continue;
    const hay = `${l.text} ${domain.replace(/[.-]/g, " ")}`.toLowerCase();
    if (!vocab.some((t) => hay.includes(t))) continue; // only links that talk about the industry
    const reject = job.minRelevance > 0 ? prequalifyCandidate(job, { externalId: `link:${domain}`, companyName: l.text || domain, nameIsGuess: true, website: l.url }, domain).reject : null;
    const id = await ingest(l.url, l.text && l.text.length >= 3 ? l.text : domain, l.sourcePage, reject);
    if (id) {
      added++;
      budget--;
    }
  }
  if (added) await logJobEvent(job.id, "info", "search", `Link graph: ${added} related site(s) found on ${crawl?.domain}`, { leadId: businessLeadId, added });
  return added;
}
