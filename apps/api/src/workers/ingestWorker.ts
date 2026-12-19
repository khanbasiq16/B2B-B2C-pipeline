import { Worker, type Job } from "bullmq";
import { eq } from "drizzle-orm";
import { createRedisConnection } from "../lib/redis";
import { logger } from "../lib/logger";
import { db } from "../db/client";
import { campaigns } from "../db/schema";
import { QUEUE_NAMES } from "../queues/names";
import { ingestQueue } from "../queues/queues";
import { ingestNextBatch, prepareScrapeTopUpIfNeeded } from "../services/apifyScraper";
import { enqueueCurrentStage } from "../queues/orchestrator";
import { deferIfPaused } from "./pauseGuard";
import { markRunStatus } from "../services/campaignRuns";

const log = logger.child({ module: "worker:ingest" });

async function markCampaignFailedOnFinalAttempt(job: Job | undefined) {
  if (!job) return;
  const attemptsMax = job.opts.attempts ?? 1;
  if (job.attemptsMade < attemptsMax) return;
  const { campaignId, campaignRunId } = job.data as { campaignId: string; campaignRunId?: string | null };
  await db
    .update(campaigns)
    .set({ status: "FAILED", lastError: job.failedReason ?? "unknown ingest error", updatedAt: new Date() })
    .where(eq(campaigns.id, campaignId));
  await markRunStatus(campaignRunId, "FAILED", { lastError: job.failedReason ?? "unknown ingest error" } as any);
  log.error({ campaignId, reason: job.failedReason }, "campaign ingest failed after max retries");
}

export function createIngestWorker() {
  const worker = new Worker(
    QUEUE_NAMES.ingest,
    async (job) => {
      const { campaignId, campaignRunId } = job.data as { campaignId: string; campaignRunId?: string | null };
      if (await deferIfPaused(ingestQueue, "ingest", job.data, job.id!)) return;

      const processed = await ingestNextBatch(campaignId, campaignRunId);
      log.info({ campaignId, processed }, "ingest batch processed");

      if (processed > 0) {
        // More of the dataset may remain — keep draining.
        await ingestQueue.add("ingest", { campaignId, campaignRunId }, { jobId: `ingest-${campaignId}-${campaignRunId ?? "legacy"}-${Date.now()}` });
        return;
      }

      // Dataset fully drained — move to the website-qualification stage.
      const topUpStarted = await prepareScrapeTopUpIfNeeded(campaignId, campaignRunId);
      if (topUpStarted) {
        await enqueueCurrentStage(campaignId, campaignRunId);
        return;
      }

      await db
        .update(campaigns)
        .set({ status: "QUALIFYING", updatedAt: new Date() })
        .where(eq(campaigns.id, campaignId));
      await markRunStatus(campaignRunId, "QUALIFYING");
      await enqueueCurrentStage(campaignId, campaignRunId);
    },
    { connection: createRedisConnection(), concurrency: 2 }
  );
  worker.on("failed", markCampaignFailedOnFinalAttempt);
  return worker;
}
