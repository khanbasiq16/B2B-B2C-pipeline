import { and, eq, ilike, or } from "drizzle-orm";
import { db, pool } from "../db/client";
import { campaignRuns, campaigns, leads } from "../db/schema";
import { redis } from "../lib/redis";
import { allQueues, sendEmailQueue } from "../queues/queues";

const delayMs = Number(process.env.SMTP_TEMP_RETRY_DELAY_MS ?? 30 * 60 * 1000);

async function main() {
  const stuck = await db
    .select({
      id: leads.id,
      campaignId: leads.campaignId,
      campaignRunId: leads.campaignRunId,
    })
    .from(leads)
    .where(
      and(
        eq(leads.emailStatus, "FAILED"),
        or(
          ilike(leads.emailError, "%421%"),
          ilike(leads.smtpResponse, "%421%"),
          ilike(leads.lastError, "%421%"),
          ilike(leads.emailError, "%454%"),
          ilike(leads.smtpResponse, "%454%"),
          ilike(leads.lastError, "%454%"),
          ilike(leads.emailError, "%temporary%"),
          ilike(leads.lastError, "%temporary%"),
          ilike(leads.emailError, "%try again later%"),
          ilike(leads.lastError, "%try again later%"),
          ilike(leads.emailError, "%too many login attempts%"),
          ilike(leads.lastError, "%too many login attempts%"),
          ilike(leads.emailError, "%ESOCKET%"),
          ilike(leads.lastError, "%ESOCKET%"),
          ilike(leads.emailError, "%ECONNREFUSED%"),
          ilike(leads.lastError, "%ECONNREFUSED%"),
          ilike(leads.emailError, "%ECONNRESET%"),
          ilike(leads.lastError, "%ECONNRESET%"),
          ilike(leads.emailError, "%ETIMEDOUT%"),
          ilike(leads.lastError, "%ETIMEDOUT%")
        )!
      )
    );

  const now = new Date();
  for (const lead of stuck) {
    await db
      .update(leads)
      .set({
        emailStatus: "QUEUED",
        lastError: null,
        emailError: null,
        emailErrorCode: null,
        smtpResponse: null,
        emailFailedAt: null,
        failureStage: null,
        updatedAt: now,
      })
      .where(eq(leads.id, lead.id));

    await sendEmailQueue.add(
      "send",
      { campaignId: lead.campaignId, campaignRunId: lead.campaignRunId, leadId: lead.id },
      {
        jobId: `send-${lead.id}-${lead.campaignRunId ?? "legacy"}-temp-smtp-${Date.now()}`,
        delay: delayMs,
      }
    );
  }

  const campaignIds = [...new Set(stuck.map((lead) => lead.campaignId))];
  const runIds = [...new Set(stuck.map((lead) => lead.campaignRunId).filter(Boolean))] as string[];

  for (const campaignId of campaignIds) {
    await db
      .update(campaigns)
      .set({ status: "SENDING", lastError: null, updatedAt: now })
      .where(eq(campaigns.id, campaignId));
  }

  for (const runId of runIds) {
    await db
      .update(campaignRuns)
      .set({ status: "SENDING", lastError: null, completedAt: null, updatedAt: now })
      .where(eq(campaignRuns.id, runId));
  }

  if (stuck.length > 0) {
    await redis.set("email-provider-throttle-until", String(Date.now() + delayMs), "PX", delayMs);
  }

  await Promise.all(allQueues.map((queue) => queue.close()));
  await redis.quit();
  await pool.end();

  console.log(JSON.stringify({ requeued: stuck.length, campaigns: campaignIds.length, runs: runIds.length, delayMs }));
  process.exit(0);
}

main().catch(async (err) => {
  console.error(err);
  await Promise.all(allQueues.map((queue) => queue.close())).catch(() => undefined);
  await redis.quit().catch(() => undefined);
  await pool.end().catch(() => undefined);
  process.exit(1);
});
