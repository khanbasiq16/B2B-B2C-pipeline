import { eq } from "drizzle-orm";
import type { Queue } from "bullmq";
import { db } from "../db/client";
import { campaigns } from "../db/schema";

const PAUSE_RECHECK_DELAY_MS = 15_000;

/**
 * Soft pause gate shared by every per-lead worker. Rather than relying on
 * BullMQ's queue-level pause (which would pause ALL campaigns sharing that
 * queue), each job checks its own campaign's status and, if paused,
 * politely re-schedules itself instead of doing any work. This means a
 * Pause click takes effect immediately for in-flight jobs without needing
 * to touch anything already sitting in Redis.
 */
export async function isCampaignPaused(campaignId: string): Promise<boolean> {
  const [c] = await db.select({ status: campaigns.status }).from(campaigns).where(eq(campaigns.id, campaignId));
  return c?.status === "PAUSED";
}

export async function deferIfPaused(
  queue: Queue,
  jobName: string,
  data: Record<string, unknown>,
  jobId: string
): Promise<boolean> {
  const campaignId = data.campaignId as string;
  if (await isCampaignPaused(campaignId)) {
    await queue.add(jobName, data, { jobId: `${jobId}-deferred-${Date.now()}`, delay: PAUSE_RECHECK_DELAY_MS });
    return true;
  }
  return false;
}
