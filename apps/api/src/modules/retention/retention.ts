import { and, eq, inArray, isNotNull, isNull, lt, notInArray, sql } from "drizzle-orm";
import { db } from "../../db/client";
import { advertisingEvidence, campaigns, retentionRuns, websiteCrawls } from "../../db/schema";
import { env } from "../../lib/env";
import { logger } from "../../lib/logger";

const log = logger.child({ module: "retention" });

/**
 * Data retention for discovery evidence. What is purged — and what is kept:
 *
 * - advertising_evidence.evidence_html (raw ad HTML) after RETENTION_EVIDENCE_HTML_DAYS.
 *   The row and its metadata (advertiser, headline, URLs, status, method,
 *   observed_at) are kept; evidence_purged_at records when the HTML went.
 * - website_crawls.pages (per-page fetch list) after RETENTION_CRAWL_PAGES_DAYS.
 *   The normalized `extracted` summary is kept; pages_purged_at is set.
 * - Old website_crawls rows after RETENTION_CRAWL_HISTORY_DAYS, except the
 *   latest crawl of each lead. business_contacts survive (crawl_id → null).
 *
 * Never touched: leads, campaigns, business_sources, business_contacts,
 * captures. Campaigns that are not finished (anything except COMPLETED,
 * COMPLETED_WITH_WARNINGS, FAILED) are protected entirely.
 *
 * Idempotent: purged rows are marked and skipped next time. Dry runs only count.
 */

export const FINISHED_STATUSES = ["COMPLETED", "COMPLETED_WITH_WARNINGS", "FAILED"] as const;

export interface RetentionSettings {
  evidenceHtmlDays: number;
  crawlPagesDays: number;
  crawlHistoryDays: number;
}

export interface RetentionSummary {
  evidenceHtmlPurged: number;
  crawlPagesPurged: number;
  crawlRowsDeleted: number;
  protectedCampaigns: number;
}

export function settingsFromEnv(): RetentionSettings {
  return {
    evidenceHtmlDays: env.RETENTION_EVIDENCE_HTML_DAYS,
    crawlPagesDays: env.RETENTION_CRAWL_PAGES_DAYS,
    crawlHistoryDays: env.RETENTION_CRAWL_HISTORY_DAYS,
  };
}

const daysAgo = (now: Date, days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

export async function runRetention(opts: {
  dryRun: boolean;
  trigger: "manual" | "schedule" | "api" | "test";
  now?: Date;
  settings?: RetentionSettings;
  /** Limit to these campaigns (used by tests). */
  campaignIds?: string[];
}): Promise<RetentionSummary & { runId: string; dryRun: boolean }> {
  const now = opts.now ?? new Date();
  const settings = opts.settings ?? settingsFromEnv();
  for (const [k, v] of Object.entries(settings)) {
    if (!Number.isInteger(v) || v < 1) throw new Error(`retention setting ${k} must be a positive number of days`);
  }

  const [run] = await db
    .insert(retentionRuns)
    .values({ dryRun: opts.dryRun, trigger: opts.trigger, settings: { ...settings } })
    .returning();

  try {
    const scope = opts.campaignIds?.length ? inArray(campaigns.id, opts.campaignIds) : undefined;
    const finished = await db
      .select({ id: campaigns.id })
      .from(campaigns)
      .where(and(inArray(campaigns.status, [...FINISHED_STATUSES]), scope));
    const [{ protectedCount }] = await db
      .select({ protectedCount: sql<number>`count(*)::int` })
      .from(campaigns)
      .where(and(notInArray(campaigns.status, [...FINISHED_STATUSES]), scope));
    const finishedIds = finished.map((c) => c.id);

    const summary: RetentionSummary = {
      evidenceHtmlPurged: 0,
      crawlPagesPurged: 0,
      crawlRowsDeleted: 0,
      protectedCampaigns: protectedCount,
    };

    if (finishedIds.length > 0) {
      const evidenceWhere = and(
        inArray(advertisingEvidence.campaignId, finishedIds),
        isNotNull(advertisingEvidence.evidenceHtml),
        isNull(advertisingEvidence.evidencePurgedAt),
        lt(advertisingEvidence.observedAt, daysAgo(now, settings.evidenceHtmlDays))
      );
      const pagesWhere = and(
        inArray(websiteCrawls.campaignId, finishedIds),
        isNotNull(websiteCrawls.pages),
        isNull(websiteCrawls.pagesPurgedAt),
        lt(websiteCrawls.startedAt, daysAgo(now, settings.crawlPagesDays))
      );
      // Older crawls of a lead that has a newer crawl.
      const historyWhere = and(
        inArray(websiteCrawls.campaignId, finishedIds),
        lt(websiteCrawls.startedAt, daysAgo(now, settings.crawlHistoryDays)),
        sql`exists (select 1 from website_crawls newer where newer.lead_id = ${websiteCrawls.leadId} and newer.started_at > ${websiteCrawls.startedAt})`
      );

      if (opts.dryRun) {
        const count = async (table: any, where: any) =>
          (await db.select({ n: sql<number>`count(*)::int` }).from(table).where(where))[0].n;
        summary.evidenceHtmlPurged = await count(advertisingEvidence, evidenceWhere);
        summary.crawlPagesPurged = await count(websiteCrawls, pagesWhere);
        summary.crawlRowsDeleted = await count(websiteCrawls, historyWhere);
      } else {
        summary.evidenceHtmlPurged = (
          await db.update(advertisingEvidence).set({ evidenceHtml: null, evidencePurgedAt: now }).where(evidenceWhere).returning({ id: advertisingEvidence.id })
        ).length;
        summary.crawlPagesPurged = (
          await db.update(websiteCrawls).set({ pages: null, pagesPurgedAt: now }).where(pagesWhere).returning({ id: websiteCrawls.id })
        ).length;
        summary.crawlRowsDeleted = (await db.delete(websiteCrawls).where(historyWhere).returning({ id: websiteCrawls.id })).length;
      }
    }

    await db.update(retentionRuns).set({ summary: { ...summary }, finishedAt: new Date() }).where(eq(retentionRuns.id, run.id));
    log.info({ runId: run.id, dryRun: opts.dryRun, trigger: opts.trigger, ...summary }, opts.dryRun ? "retention dry run" : "retention cleanup");
    return { runId: run.id, dryRun: opts.dryRun, ...summary };
  } catch (err) {
    await db
      .update(retentionRuns)
      .set({ error: (err as Error).message.slice(0, 1000), finishedAt: new Date() })
      .where(eq(retentionRuns.id, run.id));
    log.error({ runId: run.id, err: (err as Error).message }, "retention run failed");
    throw err;
  }
}
