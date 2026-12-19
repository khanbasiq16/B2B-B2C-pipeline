import { Worker, type Job } from "bullmq";
import { eq } from "drizzle-orm";
import { createRedisConnection } from "../lib/redis";
import { logger } from "../lib/logger";
import { db } from "../db/client";
import { campaigns } from "../db/schema";
import { QUEUE_NAMES } from "../queues/names";
import { scrapeQueue, pollScrapeQueue, ingestQueue } from "../queues/queues";
// The multi-scraper runner is the producer of the aggregate status this
// worker already branches on ("PARTIAL" when some scrapers succeeded and
// others failed). The single-scraper poller cannot return that.
import { startScrapeRun } from "../services/apifyScraper";
import {
  pollMultiScrapeRun,
  isTerminalAggregateScrapeStatus,
} from "../services/multiScraperRunner";
import { deferIfPaused } from "./pauseGuard";
import { recordLeadEvent } from "../services/leadEvents";
import { markRunStatus } from "../services/campaignRuns";

const log = logger.child({ module: "worker:scrape" });
const POLL_INTERVAL_MS = 8_000;

async function markCampaignFailedOnFinalAttempt(job: Job | undefined) {
  if (!job) return;
  const attemptsMax = job.opts.attempts ?? 1;
  if (job.attemptsMade < attemptsMax) return; // BullMQ will still retry this job
  const { campaignId, campaignRunId } = job.data as { campaignId: string; campaignRunId?: string | null };
  await db
    .update(campaigns)
    .set({ status: "FAILED", lastError: job.failedReason ?? "unknown scrape error", updatedAt: new Date() })
    .where(eq(campaigns.id, campaignId));
  await markRunStatus(campaignRunId, "FAILED", { lastError: job.failedReason ?? "unknown scrape error" } as any);
  await recordLeadEvent({
    campaignId,
    campaignRunId,
    status: "Error",
    message: job.failedReason ?? "Scraping failed after retries",
  });
  log.error({ campaignId, reason: job.failedReason }, "campaign scrape failed after max retries");
}

export function createScrapeWorker() {
  const worker = new Worker(
    QUEUE_NAMES.scrape,
    async (job) => {
      const { campaignId, campaignRunId } = job.data as { campaignId: string; campaignRunId?: string | null };
      if (await deferIfPaused(scrapeQueue, "start", job.data, job.id!)) return;

      await startScrapeRun(campaignId, campaignRunId);
      await pollScrapeQueue.add("poll", { campaignId, campaignRunId }, { jobId: `poll-${campaignId}-${campaignRunId ?? "legacy"}-${Date.now()}` });
    },
    { connection: createRedisConnection(), concurrency: 3 }
  );
  worker.on("failed", markCampaignFailedOnFinalAttempt);
  return worker;
}

export function createPollScrapeWorker() {
  const worker = new Worker(
    QUEUE_NAMES.pollScrape,
    async (job) => {
      const { campaignId, campaignRunId } = job.data as { campaignId: string; campaignRunId?: string | null };
      if (await deferIfPaused(pollScrapeQueue, "poll", job.data, job.id!)) return;

      const status = await pollMultiScrapeRun(campaignId, campaignRunId);
      log.info({ campaignId, status }, "polled apify run");

      if (!isTerminalAggregateScrapeStatus(status)) {
        await pollScrapeQueue.add(
          "poll",
          { campaignId, campaignRunId },
          { jobId: `poll-${campaignId}-${campaignRunId ?? "legacy"}-${Date.now()}`, delay: POLL_INTERVAL_MS }
        );
        return;
      }

      if (status === "SUCCEEDED" || status === "PARTIAL") {
        await db
          .update(campaigns)
          .set({ status: "ENRICHING", updatedAt: new Date() })
          .where(eq(campaigns.id, campaignId));
        await markRunStatus(campaignRunId, "ENRICHING");
        await recordLeadEvent({
          campaignId,
          campaignRunId,
          status: status === "PARTIAL" ? "Error" : "Searching",
          message: status === "PARTIAL" ? "Some scrapers failed; ingesting successful scraper results" : "Scraping finished; ingesting leads",
        });
        await ingestQueue.add("ingest", { campaignId, campaignRunId }, { jobId: `ingest-${campaignId}-${campaignRunId ?? "legacy"}-${Date.now()}` });
      } else {
        await db
          .update(campaigns)
          .set({ status: "FAILED", lastError: `Apify run ended with status ${status}`, updatedAt: new Date() })
          .where(eq(campaigns.id, campaignId));
        await markRunStatus(campaignRunId, "FAILED", { lastError: `Apify run ended with status ${status}` } as any);
        await recordLeadEvent({
          campaignId,
          campaignRunId,
          status: "Error",
          message: `Scraping ended with status ${status}`,
        });
      }
    },
    { connection: createRedisConnection(), concurrency: 3 }
  );
  worker.on("failed", markCampaignFailedOnFinalAttempt);
  return worker;
}
