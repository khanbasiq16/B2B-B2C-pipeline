import { Queue, Worker } from "bullmq";
import { createRedisConnection } from "../lib/redis";
import { env } from "../lib/env";
import { logger } from "../lib/logger";
import { runRetention } from "../modules/retention/retention";

const log = logger.child({ module: "worker:retention" });
const QUEUE = "maintenance-retention";

/**
 * Scheduled retention. Only registered when RETENTION_ENABLED=true; then it
 * runs every RETENTION_INTERVAL_HOURS, as a dry run unless
 * RETENTION_DRY_RUN=false. When disabled, any previously scheduled repeat is
 * removed so turning it off really stops it.
 */
export async function setupRetentionSchedule(): Promise<Worker | null> {
  const queue = new Queue(QUEUE, { connection: createRedisConnection() });
  for (const job of await queue.getRepeatableJobs()) {
    await queue.removeRepeatableByKey(job.key);
  }
  if (!env.RETENTION_ENABLED) {
    log.info("retention schedule disabled (RETENTION_ENABLED=false)");
    await queue.close();
    return null;
  }
  await queue.add(
    "retention",
    {},
    { repeat: { every: env.RETENTION_INTERVAL_HOURS * 60 * 60 * 1000 }, removeOnComplete: 50, removeOnFail: 50 }
  );
  await queue.close();
  log.info({ everyHours: env.RETENTION_INTERVAL_HOURS, dryRun: env.RETENTION_DRY_RUN }, "retention schedule registered");
  return new Worker(
    QUEUE,
    async () => runRetention({ dryRun: env.RETENTION_DRY_RUN, trigger: "schedule" }),
    { connection: createRedisConnection(), concurrency: 1 }
  );
}
