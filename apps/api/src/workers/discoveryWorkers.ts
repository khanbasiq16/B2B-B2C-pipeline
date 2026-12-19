import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../lib/redis";
import { env } from "../lib/env";
import { logger } from "../lib/logger";
import { QUEUE_NAMES } from "../queues/names";
import { discoveryCrawlQueue, discoverySourceQueue } from "../queues/queues";
import { DeferJob, failCrawlJob, failSourceJob, processCrawlJob, processSourceJob } from "../modules/leadDatabase/processors";
import { syncSourceRegistry } from "../modules/leadDatabase/sources/registry";
import { SOURCE_JOB_ATTEMPTS, SOURCE_JOB_BACKOFF } from "../modules/leadDatabase/jobs";
import { logJobEvent } from "../modules/leadDatabase/jobEvents";

const log = logger.child({ module: "worker:discovery" });

function isFinal(job: Job, err: Error) {
  return err?.name === "UnrecoverableError" || job.attemptsMade >= (job.opts.attempts ?? 1);
}

/**
 * Two queues: discovery-source (one job per source of a discovery job, low
 * concurrency, per-source rate limits) and discovery-crawl (one job per
 * business website: crawl → extract → validate → dedupe → score, run as one
 * idempotent unit so a retry never half-applies a lead). Paused jobs and busy
 * domains re-queue themselves with a delay instead of failing.
 */
export async function createDiscoveryWorkers() {
  await syncSourceRegistry();

  const sourceWorker = new Worker(
    QUEUE_NAMES.discoverySource,
    async (job) => {
      const { jobId, sourceId } = job.data as { jobId: string; sourceId: string };
      try {
        await processSourceJob(jobId, sourceId);
      } catch (err) {
        if (err instanceof DeferJob) {
          await discoverySourceQueue.add("source", job.data, {
            jobId: `${job.id}-d${Date.now()}`,
            delay: err.delayMs,
            attempts: SOURCE_JOB_ATTEMPTS,
            backoff: SOURCE_JOB_BACKOFF,
          });
          return;
        }
        throw err;
      }
    },
    { connection: createRedisConnection(), concurrency: env.DISCOVERY_SOURCE_CONCURRENCY }
  );
  sourceWorker.on("failed", (job, err) => {
    if (!job) return;
    const { jobId, sourceId } = job.data as { jobId: string; sourceId: string };
    if (!isFinal(job, err)) {
      const attempts = job.opts.attempts ?? 1;
      const base = typeof job.opts.backoff === "object" ? job.opts.backoff.delay ?? 0 : job.opts.backoff ?? 0;
      const waitS = Math.round((base * 2 ** (job.attemptsMade - 1)) / 1000);
      logJobEvent(jobId, "warning", "retry", `${sourceId}: attempt ${job.attemptsMade}/${attempts} failed, retrying in ~${waitS}s`, { sourceId, attempt: job.attemptsMade, attempts }).catch(() => undefined);
      return;
    }
    failSourceJob(jobId, sourceId, err.message).catch((e) => log.error({ err: (e as Error).message }, "could not record source failure"));
  });

  const crawlWorker = new Worker(
    QUEUE_NAMES.discoveryCrawl,
    async (job) => {
      const { jobId, businessLeadId } = job.data as { jobId: string; businessLeadId: string };
      try {
        await processCrawlJob(jobId, businessLeadId);
      } catch (err) {
        if (err instanceof DeferJob) {
          await discoveryCrawlQueue.add("crawl", job.data, { jobId: `${job.id}-d${Date.now()}`, delay: err.delayMs });
          return;
        }
        throw err;
      }
    },
    { connection: createRedisConnection(), concurrency: env.CRAWLER_CONCURRENCY }
  );
  crawlWorker.on("failed", (job, err) => {
    if (!job || !isFinal(job, err)) return;
    const { jobId, businessLeadId } = job.data as { jobId: string; businessLeadId: string };
    failCrawlJob(jobId, businessLeadId, err.message).catch((e) => log.error({ err: (e as Error).message }, "could not record crawl failure"));
  });

  return [sourceWorker, crawlWorker];
}
