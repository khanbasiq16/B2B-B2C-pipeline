import { Worker, type Job } from "bullmq";
import { eq, and } from "drizzle-orm";
import { createRedisConnection, redis } from "../lib/redis";
import { logger } from "../lib/logger";
import { db } from "../db/client";
import { campaigns, leads, emailEvents } from "../db/schema";
import { QUEUE_NAMES } from "../queues/names";
import { sendEmailQueue } from "../queues/queues";
import { env } from "../lib/env";
import { sendLeadEmail } from "../email/send";
import { maybeAdvanceCampaign } from "../queues/orchestrator";
import { canRunEmailDelivery, withLeadLock } from "../queues/leadPipeline";
import { deferIfPaused } from "./pauseGuard";
import { recordLeadEvent } from "../services/leadEvents";
import { syncCampaignRunStats } from "../services/campaignRuns";

const log = logger.child({ module: "worker:send" });
const SMTP_THROTTLE_KEY = "email-provider-throttle-until";
const LOCK_BUSY_RETRY_MS = 10_000;

function todayKey(): string {
  return `email-daily-count:${new Date().toISOString().slice(0, 10)}`;
}

async function underDailyCap(): Promise<boolean> {
  const key = todayKey();
  const count = await redis.get(key);
  return (count ? parseInt(count, 10) : 0) < env.MAX_EMAILS_PER_DAY;
}

async function incrementDailyCount() {
  const key = todayKey();
  const tx = redis.multi();
  tx.incr(key);
  tx.expire(key, 172_800); // 2 days, generous safety margin
  await tx.exec();
}

async function getProviderThrottleDelay(): Promise<number> {
  const until = await redis.get(SMTP_THROTTLE_KEY);
  if (!until) return 0;
  const delay = parseInt(until, 10) - Date.now();
  return Number.isFinite(delay) && delay > 0 ? delay : 0;
}

async function throttleProvider(delayMs: number) {
  await redis.set(SMTP_THROTTLE_KEY, String(Date.now() + delayMs), "PX", delayMs);
}

function msUntilNextUtcMidnight(): number {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0));
  return next.getTime() - now.getTime();
}

export function createSendWorker() {
  const worker = new Worker(
    QUEUE_NAMES.sendEmail,
    async (job) => {
      const { campaignId, campaignRunId, leadId } = job.data as {
        campaignId: string;
        campaignRunId?: string | null;
        leadId: string;
      };
      if (await deferIfPaused(sendEmailQueue, "send", job.data, job.id!)) return;

      const [owner] = await db
        .select({ status: campaigns.status, requireApproval: campaigns.requireApproval })
        .from(campaigns)
        .where(eq(campaigns.id, campaignId));
      if (!owner || owner.status === "FAILED") {
        log.info({ campaignId, leadId, status: owner?.status ?? "deleted" }, "send skipped: campaign stopped");
        return;
      }

      const lockResult = await withLeadLock(leadId, "EMAIL_DELIVERY", async () => {
        const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
        if (!lead) return;
        const runId = campaignRunId ?? lead.campaignRunId;

        if (lead.emailStatus === "SENT") {
          await maybeAdvanceCampaign(campaignId);
          return; // idempotency guard
        }

        const gate = canRunEmailDelivery(lead, owner);
        if (!gate.ok) {
          log.info({ leadId, reason: gate.reason }, "email delivery blocked by sequential pipeline guard");
          if (owner.requireApproval && lead.emailReview !== "APPROVED" && lead.emailStatus === "QUEUED") {
            await db.update(leads).set({ emailStatus: "READY", pipelineCurrentStage: null, updatedAt: new Date() }).where(eq(leads.id, leadId));
          }
          await maybeAdvanceCampaign(campaignId);
          return;
        }

        // Crash-recovery guard: reconcile if a SENT event already exists.
        const existingSentEvent = await db
          .select()
          .from(emailEvents)
          .where(and(eq(emailEvents.leadId, leadId)))
          .then((rows) => rows.find((r) => r.type === "SENT"));
        if (existingSentEvent) {
          await db
            .update(leads)
            .set({ emailStatus: "SENT", pipelineCurrentStage: null, isTestSend: false, updatedAt: new Date() })
            .where(eq(leads.id, leadId));
          await syncCampaignRunStats(runId);
          await maybeAdvanceCampaign(campaignId);
          return;
        }

        if (!(await underDailyCap())) {
          log.info({ leadId }, "daily send cap reached, deferring to next UTC day");
          await sendEmailQueue.add(
            "send",
            job.data,
            { jobId: `send-${leadId}-${runId ?? "legacy"}-${Date.now()}`, delay: msUntilNextUtcMidnight() }
          );
          return;
        }

        const providerDelay = await getProviderThrottleDelay();
        if (providerDelay > 0) {
          log.info({ leadId, delayMs: providerDelay }, "SMTP provider is throttled, deferring send");
          await sendEmailQueue.add(
            "send",
            job.data,
            { jobId: `send-${leadId}-${runId ?? "legacy"}-smtp-throttle-${Date.now()}`, delay: providerDelay }
          );
          return;
        }

        await db
          .update(leads)
          .set({ emailStatus: "SENDING", pipelineCurrentStage: "EMAIL_DELIVERY", updatedAt: new Date() })
          .where(eq(leads.id, leadId));

        try {
          const outcome = await sendLeadEmail(leadId);
          if (outcome.status === "sent") {
            await incrementDailyCount();
            await syncCampaignRunStats(runId);
          }
          if (outcome.status === "deferred") {
            await throttleProvider(outcome.retryAfterMs);
            await syncCampaignRunStats(runId);
            await sendEmailQueue.add(
              "send",
              job.data,
              { jobId: `send-${leadId}-${runId ?? "legacy"}-smtp-deferred-${Date.now()}`, delay: outcome.retryAfterMs }
            );
            return;
          }
          if (outcome.status === "suppressed") {
            log.info({ leadId, reason: outcome.reason }, "send suppressed");
            await db
              .update(leads)
              .set({ emailStatus: "UNSUBSCRIBED", lastError: outcome.reason, updatedAt: new Date() })
              .where(eq(leads.id, leadId));
            await syncCampaignRunStats(runId);
          }
        } finally {
          await db
            .update(leads)
            .set({ pipelineCurrentStage: null, updatedAt: new Date() })
            .where(eq(leads.id, leadId));
        }

        await maybeAdvanceCampaign(campaignId);
      });

      if (!lockResult.acquired) {
        await sendEmailQueue.add("send", job.data, {
          jobId: `${job.id}-lock-${Date.now()}`,
          delay: LOCK_BUSY_RETRY_MS,
        });
      }
    },
    {
      connection: createRedisConnection(),
      concurrency: env.EMAIL_BATCH_SIZE,
      limiter: { max: env.EMAIL_BATCH_SIZE, duration: Math.max(env.EMAIL_SEND_DELAY_MS * env.EMAIL_BATCH_SIZE, 1000) },
    }
  );

  worker.on("failed", (job) => onFinalFailure(job));
  return worker;
}

async function onFinalFailure(job: Job | undefined) {
  if (!job) return;
  const attemptsMax = job.opts.attempts ?? 1;
  if (job.attemptsMade < attemptsMax) return;
  const { leadId, campaignId, campaignRunId } = job.data as { leadId: string; campaignId: string; campaignRunId?: string | null };
  await db
    .update(leads)
    .set({
      emailStatus: "FAILED",
      pipelineCurrentStage: null,
      lastError: job.failedReason ?? "unknown error",
      emailError: job.failedReason ?? "unknown error",
      emailErrorCode: null,
      emailFailedAt: new Date(),
      failureStage: "SMTP_SEND_FAILED",
      updatedAt: new Date(),
    })
    .where(eq(leads.id, leadId));
  await recordLeadEvent({
    campaignId,
    campaignRunId,
    leadId,
    status: "Email Failed",
    message: job.failedReason ?? "Email send failed after retries",
    payload: { stage: "EMAIL_DELIVERY" },
  });
  await syncCampaignRunStats(campaignRunId);
  await maybeAdvanceCampaign(campaignId);
}
