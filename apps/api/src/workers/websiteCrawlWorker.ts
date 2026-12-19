import { Worker, type Job } from "bullmq";
import { eq } from "drizzle-orm";
import { createRedisConnection } from "../lib/redis";
import { logger } from "../lib/logger";
import { env } from "../lib/env";
import { db } from "../db/client";
import { campaigns, leads } from "../db/schema";
import { QUEUE_NAMES } from "../queues/names";
import { websiteCrawlQueue } from "../queues/queues";
import { maybeAdvanceCampaign } from "../queues/orchestrator";
import { crawlLead, DomainBusyError } from "../modules/discovery/crawler/crawlLead";
import { recordLeadEvent } from "../services/leadEvents";
import { deferIfPaused } from "./pauseGuard";

const log = logger.child({ module: "worker:websiteCrawl" });
const DOMAIN_BUSY_RETRY_MS = 20_000;

interface CrawlJobData {
  campaignId: string;
  campaignRunId?: string | null;
  leadId: string;
}

async function markLeadFailedOnFinalAttempt(job: Job | undefined) {
  if (!job) return;
  if (job.attemptsMade < (job.opts.attempts ?? 1)) return;
  const { campaignId, campaignRunId, leadId } = job.data as CrawlJobData;
  // Never drop a lead silently: it leaves the crawl stage as FAILED and the
  // campaign can still advance.
  await db
    .update(leads)
    .set({ scrapeStatus: "FAILED", failureStage: "SCRAPING_FAILED", lastError: job.failedReason ?? "website crawl failed", updatedAt: new Date() })
    .where(eq(leads.id, leadId));
  await recordLeadEvent({ campaignId, campaignRunId, leadId, status: "Error", message: `Website crawl failed: ${job.failedReason}` });
  await maybeAdvanceCampaign(campaignId);
}

export function createWebsiteCrawlWorker() {
  const worker = new Worker(
    QUEUE_NAMES.websiteCrawl,
    async (job) => {
      const data = job.data as CrawlJobData;
      if (await deferIfPaused(websiteCrawlQueue, "crawl", job.data, job.id!)) return;
      const [campaign] = await db.select({ status: campaigns.status }).from(campaigns).where(eq(campaigns.id, data.campaignId));
      if (!campaign || campaign.status === "FAILED") return; // stopped or deleted

      try {
        await crawlLead(data.leadId);
      } catch (err) {
        if (err instanceof DomainBusyError) {
          await websiteCrawlQueue.add("crawl", data, { jobId: `${job.id}-busy-${Date.now()}`, delay: DOMAIN_BUSY_RETRY_MS });
          return;
        }
        throw err;
      }
      await maybeAdvanceCampaign(data.campaignId);
    },
    { connection: createRedisConnection(), concurrency: env.CRAWLER_CONCURRENCY }
  );
  worker.on("failed", (job) => {
    markLeadFailedOnFinalAttempt(job).catch((err) => log.error({ err }, "failed to record crawl failure"));
  });
  return worker;
}
