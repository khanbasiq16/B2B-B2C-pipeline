import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "../../db/client";
import { businessLeads, campaigns, emailEvents, leads, suppressionEntries } from "../../db/schema";
import { logger } from "../../lib/logger";
import { consentStates } from "../whatsapp/consent";
import { ensureCampaignRun } from "../../services/campaignRuns";
import { recordLeadEvent } from "../../services/leadEvents";

const log = logger.child({ module: "leadDatabase:campaignLink" });

/** Campaign discovery modes whose leads are supplied manually (no Apify scrape on Start). */
export const MANUAL_DISCOVERY_MODES = ["search_capture", "lead_database"];

export function acceptsManualLeads(c: { status: string; discoveryMode: string }): boolean {
  if (c.status === "DRAFT" || c.status === "PAUSED") return true;
  return MANUAL_DISCOVERY_MODES.includes(c.discoveryMode) && c.status === "ENRICHING";
}

export interface AddToCampaignResult {
  campaignId: string;
  requested: number;
  added: number;
  alreadyInCampaign: number;
  skipped: { businessLeadId: string; reason: string }[];
}

export const MAX_ADD_PER_REQUEST = 5_000;

/**
 * Adds Lead Database records to an existing campaign through the existing
 * campaign-lead rows (`leads` with business_lead_id). Never sends anything:
 * the campaign's own Start/TEST/LIVE flow decides what happens next.
 */
export async function addLeadsToCampaign(input: {
  campaignId: string;
  businessLeadIds: string[];
  excludeDuplicates: boolean;
  actor: string;
}): Promise<AddToCampaignResult> {
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, input.campaignId));
  if (!campaign) throw Object.assign(new Error("campaign not found"), { status: 404 });
  if (!acceptsManualLeads(campaign)) {
    throw Object.assign(new Error(`leads can only be added to DRAFT or PAUSED campaigns (this one is ${campaign.status}); re-run it or create a new campaign`), { status: 409 });
  }
  const ids = [...new Set(input.businessLeadIds)].slice(0, MAX_ADD_PER_REQUEST);
  const result: AddToCampaignResult = { campaignId: campaign.id, requested: ids.length, added: 0, alreadyInCampaign: 0, skipped: [] };
  if (ids.length === 0) return result;

  const run = await ensureCampaignRun(campaign);
  const rows = await db.select().from(businessLeads).where(inArray(businessLeads.id, ids));
  const found = new Set(rows.map((r) => r.id));
  for (const id of ids) if (!found.has(id)) result.skipped.push({ businessLeadId: id, reason: "not found" });

  // Suppression: explicit list, earlier unsubscribes, bounces and complaints.
  const emails = rows.map((r) => r.email).filter((e): e is string => Boolean(e));
  const domains = rows.map((r) => r.domain).filter((d): d is string => Boolean(d));
  const suppressed = new Set<string>();
  if (emails.length || domains.length) {
    const s = await db
      .select({ email: suppressionEntries.email, domain: suppressionEntries.domain })
      .from(suppressionEntries)
      .where(or(emails.length ? inArray(suppressionEntries.email, emails) : undefined, domains.length ? inArray(suppressionEntries.domain, domains) : undefined));
    for (const x of s) {
      if (x.email) suppressed.add(`e:${x.email}`);
      if (x.domain) suppressed.add(`d:${x.domain}`);
    }
  }
  if (emails.length) {
    const optedOut = await db
      .selectDistinct({ email: leads.email })
      .from(leads)
      .leftJoin(emailEvents, eq(emailEvents.leadId, leads.id))
      .where(and(inArray(leads.email, emails), or(eq(leads.unsubscribeStatus, true), inArray(emailEvents.type, ["BOUNCED", "COMPLAINED", "UNSUBSCRIBED"]))));
    for (const o of optedOut) if (o.email) suppressed.add(`e:${o.email}`);
  }

  const channel = campaign.channel ?? "EMAIL";
  const waOptOut = new Set<string>();
  if (channel !== "EMAIL") {
    const states = await consentStates("WHATSAPP", rows.map((r) => r.whatsapp ?? ""));
    for (const [addr, st] of states) if (st === "OPTED_OUT") waOptOut.add(addr);
  }

  for (const r of rows) {
    const skip = (reason: string) => result.skipped.push({ businessLeadId: r.id, reason });
    if (r.status === "DO_NOT_CONTACT" || r.status === "REJECTED") {
      skip(`lead status is ${r.status}`);
      continue;
    }
    if (r.duplicateOfId && input.excludeDuplicates) {
      skip("duplicate of another lead");
      continue;
    }
    // Email channel: a usable, non-suppressed address. WhatsApp: a published WhatsApp number not opted out.
    const emailProblem = !r.email
      ? "no email address"
      : ["INVALID", "DISPOSABLE"].includes(r.emailStatus)
        ? `email is ${r.emailStatus}`
        : suppressed.has(`e:${r.email}`) || (r.domain && suppressed.has(`d:${r.domain}`))
          ? "suppressed, unsubscribed, bounced or complained"
          : null;
    const waProblem = !r.whatsapp ? "no published WhatsApp number" : waOptOut.has(r.whatsapp) ? "opted out of WhatsApp" : null;
    const problem = channel === "WHATSAPP" ? waProblem : channel === "MULTI_CHANNEL" ? (emailProblem && waProblem ? `${emailProblem}; ${waProblem}` : null) : emailProblem;
    if (problem) {
      skip(problem);
      continue;
    }
    const inserted = await db
      .insert(leads)
      .values({
        campaignId: campaign.id,
        campaignRunId: run.id,
        businessLeadId: r.id,
        companyName: r.companyName,
        website: r.website,
        domain: r.domain,
        // A suppressed email is not carried into a multi-channel campaign.
        email: emailProblem ? null : r.email,
        phone: r.phone,
        whatsapp: waProblem ? null : r.whatsapp,
        address: r.address,
        city: r.city,
        state: r.state,
        country: r.country ?? r.countryCode,
        category: r.category ?? r.industry,
        facebook: r.social?.facebook ?? null,
        instagram: r.social?.instagram ?? null,
        linkedin: r.social?.linkedin ?? null,
        contactPageUrl: r.contactPageUrl,
        source: "lead_database",
        sourceProvider: "Lead Database",
        sourceScraper: "Lead Database",
        leadSources: [
          { scraperConfigId: null, scraperName: "Lead Database", provider: "lead_database", actorId: r.id, runId: null, discoveredAt: r.firstDiscoveredAt.toISOString() },
        ],
        // Already scraped/imported from Lead Database; Email Discovery runs
        // strictly in Stage 3 after Qualification (Stage 2) completes.
        scrapeStatus: "SCRAPED",
        qualificationStatus: "PENDING",
        emailDiscoveryStatus: "PENDING",
        emailGenerationStatus: "PENDING",
        emailStatus: "NOT_READY",
      })
      // Either unique index (campaign+business lead, campaign+domain) means it's already there.
      .onConflictDoNothing()
      .returning({ id: leads.id });
    if (inserted.length) result.added++;
    else result.alreadyInCampaign++;
  }

  if (result.added > 0) {
    const [{ n }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(leads)
      .where(and(eq(leads.campaignId, campaign.id), eq(leads.campaignRunId, run.id)));
    await db.update(campaigns).set({ scrapedCount: n, updatedAt: new Date() }).where(eq(campaigns.id, campaign.id));
    await recordLeadEvent({
      campaignId: campaign.id,
      campaignRunId: run.id,
      status: "Campaign Updated",
      message:
        ids.length === 1 && rows[0]
          ? `${input.actor} added ${rows[0].companyName}${rows[0].domain ? ` (${rows[0].domain})` : ""}${rows[0].email ? ` <${rows[0].email}>` : ""} to the campaign`
          : `${input.actor} added ${result.added} lead(s) from the Lead Database (${result.alreadyInCampaign} already in campaign, ${result.skipped.length} skipped)`,
    });
  }
  log.info({ campaignId: campaign.id, actor: input.actor, added: result.added, already: result.alreadyInCampaign, skipped: result.skipped.length }, "leads added to campaign");
  return result;
}
