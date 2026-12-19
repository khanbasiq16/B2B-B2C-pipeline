import { and, desc, eq, sql } from "drizzle-orm";
import { createId } from "@paralleldrive/cuid2";
import { db } from "../db/client";
import { campaignRuns, campaigns, leads } from "../db/schema";

type CampaignRow = typeof campaigns.$inferSelect;
type CampaignRunRow = typeof campaignRuns.$inferSelect;

export function campaignConfigSnapshot(campaign: CampaignRow) {
  return {
    name: campaign.name,
    description: campaign.description,
    industry: campaign.industry,
    location: campaign.location,
    searchKeywords: campaign.searchKeywords ?? [],
    targetLeadCount: campaign.targetLeadCount,
    scraperConfigId: campaign.scraperConfigId,
    scraperConfigIds: campaign.scraperConfigIds ?? [],
    leadLimitMode: campaign.leadLimitMode,
    emailSubjectTemplate: campaign.emailSubjectTemplate,
    emailBodyTemplate: campaign.emailBodyTemplate,
    senderName: campaign.senderName,
    outreachStrategy: campaign.outreachStrategy,
    customPitch: campaign.customPitch,
    emailDetailLevel: campaign.emailDetailLevel,
    emailTone: campaign.emailTone,
    customTone: campaign.customTone,
  };
}

export async function latestCampaignRun(campaignId: string): Promise<CampaignRunRow | null> {
  const [run] = await db
    .select()
    .from(campaignRuns)
    .where(eq(campaignRuns.campaignId, campaignId))
    .orderBy(desc(campaignRuns.runNumber))
    .limit(1);
  return run ?? null;
}

export async function getCurrentCampaignRun(campaignId: string): Promise<CampaignRunRow | null> {
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!campaign?.currentCampaignRunId) return await latestCampaignRun(campaignId);
  const [run] = await db
    .select()
    .from(campaignRuns)
    .where(and(eq(campaignRuns.id, campaign.currentCampaignRunId), eq(campaignRuns.campaignId, campaignId)))
    .limit(1);
  return run ?? (await latestCampaignRun(campaignId));
}

export async function getCurrentCampaignRunId(campaignId: string): Promise<string | null> {
  return (await getCurrentCampaignRun(campaignId))?.id ?? null;
}

export async function ensureCampaignRun(campaign: CampaignRow): Promise<CampaignRunRow> {
  if (campaign.currentCampaignRunId) {
    const [existing] = await db
      .select()
      .from(campaignRuns)
      .where(eq(campaignRuns.id, campaign.currentCampaignRunId))
      .limit(1);
    if (existing) return existing;
  }

  const [latest] = await db
    .select()
    .from(campaignRuns)
    .where(eq(campaignRuns.campaignId, campaign.id))
    .orderBy(desc(campaignRuns.runNumber))
    .limit(1);

  if (latest) {
    await db
      .update(campaigns)
      .set({ currentCampaignRunId: latest.id, updatedAt: new Date() })
      .where(eq(campaigns.id, campaign.id));
    return latest;
  }

  // Concurrent callers (e.g. two captures arriving at once for a new
  // campaign) may both get here; the unique (campaign_id, run_number) index
  // lets exactly one insert win and the others reuse that run.
  const [created] = await db
    .insert(campaignRuns)
    .values({
      campaignId: campaign.id,
      runNumber: 1,
      runUid: `run-${createId()}`,
      status: campaign.status,
      configSnapshot: campaignConfigSnapshot(campaign),
      leadsRequested: campaign.targetLeadCount,
      leadsFound: campaign.scrapedCount,
      validEmails: campaign.emailReadyCount + campaign.emailsSent,
      emailsSent: campaign.emailsSent,
      emailsFailed: campaign.emailsFailed,
      replies: campaign.replies,
      startedAt: campaign.status === "DRAFT" ? null : campaign.createdAt,
      completedAt: ["COMPLETED", "COMPLETED_WITH_WARNINGS", "FAILED"].includes(campaign.status) ? campaign.updatedAt : null,
      lastError: campaign.lastError,
    })
    .onConflictDoNothing({ target: [campaignRuns.campaignId, campaignRuns.runNumber] })
    .returning();

  if (!created) {
    const [winner] = await db
      .select()
      .from(campaignRuns)
      .where(and(eq(campaignRuns.campaignId, campaign.id), eq(campaignRuns.runNumber, 1)))
      .limit(1);
    return winner;
  }

  await db
    .update(campaigns)
    .set({ currentCampaignRunId: created.id, updatedAt: new Date() })
    .where(eq(campaigns.id, campaign.id));
  return created;
}

export async function createCampaignRun(campaign: CampaignRow): Promise<CampaignRunRow> {
  const [{ nextRunNumber }] = await db
    .select({ nextRunNumber: sql<number>`coalesce(max(${campaignRuns.runNumber}), 0)::int + 1` })
    .from(campaignRuns)
    .where(eq(campaignRuns.campaignId, campaign.id));

  const [run] = await db
    .insert(campaignRuns)
    .values({
      campaignId: campaign.id,
      runNumber: nextRunNumber ?? 1,
      runUid: `run-${createId()}`,
      status: "SCRAPING",
      configSnapshot: campaignConfigSnapshot(campaign),
      leadsRequested: campaign.targetLeadCount,
      startedAt: new Date(),
    })
    .returning();
  return run;
}

export async function markRunStatus(campaignRunId: string | null | undefined, status: CampaignRow["status"], fields: Partial<CampaignRunRow> = {}) {
  if (!campaignRunId) return;
  await db
    .update(campaignRuns)
    .set({
      status,
      ...fields,
      ...(fields.completedAt || ["COMPLETED", "COMPLETED_WITH_WARNINGS", "FAILED"].includes(status) ? { completedAt: fields.completedAt ?? new Date() } : {}),
      updatedAt: new Date(),
    })
    .where(eq(campaignRuns.id, campaignRunId));
}

export async function syncCampaignRunStats(campaignRunId: string | null | undefined) {
  if (!campaignRunId) return;
  const [row] = await db
    .select({
      leadsFound: sql<number>`count(*)::int`,
      validEmails: sql<number>`count(*) filter (where ${leads.email} is not null)::int`,
      emailsSent: sql<number>`count(*) filter (where ${leads.emailStatus} in ('SENT','REPLIED'))::int`,
      emailsFailed: sql<number>`count(*) filter (where ${leads.emailStatus} = 'FAILED')::int`,
      emailsBounced: sql<number>`count(*) filter (where ${leads.emailStatus} = 'UNSUBSCRIBED' and ${leads.emailFailedAt} is not null)::int`,
      replies: sql<number>`count(*) filter (where ${leads.emailStatus} = 'REPLIED')::int`,
    })
    .from(leads)
    .where(eq(leads.campaignRunId, campaignRunId));

  await db
    .update(campaignRuns)
    .set({
      leadsFound: row?.leadsFound ?? 0,
      validEmails: row?.validEmails ?? 0,
      emailsSent: row?.emailsSent ?? 0,
      emailsFailed: row?.emailsFailed ?? 0,
      emailsBounced: row?.emailsBounced ?? 0,
      replies: row?.replies ?? 0,
      updatedAt: new Date(),
    })
    .where(eq(campaignRuns.id, campaignRunId));
}
