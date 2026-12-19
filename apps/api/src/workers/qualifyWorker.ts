import { Worker, type Job } from "bullmq";
import { eq } from "drizzle-orm";
import { createRedisConnection } from "../lib/redis";
import { logger } from "../lib/logger";
import { db } from "../db/client";
import { campaigns, leads } from "../db/schema";
import { QUEUE_NAMES } from "../queues/names";
import { qualifyQueue } from "../queues/queues";
import { env } from "../lib/env";
import { qualifyWebsiteWithAI } from "../services/aiQualifier";
import { maybeAdvanceCampaign } from "../queues/orchestrator";
import { deferIfPaused } from "./pauseGuard";
import { recordLeadEvent } from "../services/leadEvents";
import { syncCampaignRunStats } from "../services/campaignRuns";

const log = logger.child({ module: "worker:qualify" });

export function createQualifyWorker() {
  const worker = new Worker(
    QUEUE_NAMES.qualify,
    async (job) => {
      const { campaignId, campaignRunId, leadId } = job.data as {
        campaignId: string;
        campaignRunId?: string | null;
        leadId: string;
      };
      if (await deferIfPaused(qualifyQueue, "qualify", job.data, job.id!)) return;

      const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
      if (!lead) return;
      if (!["PENDING", "ANALYZING"].includes(lead.qualificationStatus)) {
        // Already handled by another job (idempotency guard).
        await maybeAdvanceCampaign(campaignId);
        return;
      }

      await db.update(leads).set({ qualificationStatus: "ANALYZING", updatedAt: new Date() }).where(eq(leads.id, leadId));
      await recordLeadEvent({
        campaignId,
        campaignRunId,
        leadId,
        status: "Searching",
        message: `Checking website/contact details for ${lead.companyName}`,
      });

      if (!lead.website) {
        await db
          .update(leads)
          .set({
            qualificationStatus: "DISQUALIFIED",
            lastError: "no website",
            failureStage: "EMAIL_DISCOVERY_FAILED",
            updatedAt: new Date(),
          })
          .where(eq(leads.id, leadId));
        await recordLeadEvent({
          campaignId,
          campaignRunId,
          leadId,
          status: "Skipped",
          message: `Skipped ${lead.companyName}: no website`,
          payload: { error: "no website" },
        });
        await maybeAdvanceCampaign(campaignId);
        return;
      }

      const result = await qualifyWebsiteWithAI(lead.website, { leadId, campaignId, campaignRunId });

      // A lead we cannot reach by email cannot proceed through the
      // outreach half of the pipeline, so it's disqualified here even
      // though its website may show a strong opportunity score — this
      // keeps the score itself an honest "how bad is their site" signal.
      const [owner] = await db.select({ channel: campaigns.channel }).from(campaigns).where(eq(campaigns.id, campaignId));
      const channel = owner?.channel ?? "EMAIL";
      const reachable =
        channel === "WHATSAPP" ? Boolean(lead.whatsapp) : channel === "MULTI_CHANNEL" ? Boolean(lead.email || lead.whatsapp) : Boolean(lead.email);
      const qualificationStatus = reachable ? "QUALIFIED" : "DISQUALIFIED";
      const unreachableReason = channel === "WHATSAPP" ? "no published WhatsApp number" : channel === "MULTI_CHANNEL" ? "no public email or WhatsApp number" : "no public email found";

      await db
        .update(leads)
        .set({
          qualificationStatus,
          websiteOpportunityScore: result.opportunityScore,
          websiteIssues: result.issues,
          contactPageUrl: lead.contactPageUrl ?? result.discoveredContactPageUrl,
          lastError: result.aiError
            ? `AI analysis unavailable (${result.aiError.message}); scored offline`
            : qualificationStatus === "DISQUALIFIED"
              ? unreachableReason
              : null,
          // Records that AI scoring was attempted and failed, while the
          // heuristic fallback keeps the lead moving through the pipeline.
          failureStage: result.aiError
            ? "AI_ANALYSIS_FAILED"
            : qualificationStatus === "DISQUALIFIED"
              ? "EMAIL_DISCOVERY_FAILED"
              : null,
          updatedAt: new Date(),
        })
        .where(eq(leads.id, leadId));

      if (result.aiError) {
        await recordLeadEvent({
          campaignId,
          campaignRunId,
          leadId,
          status: "Error",
          message: `AI analysis failed for ${lead.companyName}: ${result.aiError.message}. Scored with offline rules instead.`,
          payload: { code: result.aiError.code, scoredBy: result.scoredBy },
        });
      }

      await recordLeadEvent({
        campaignId,
        campaignRunId,
        leadId,
        status: qualificationStatus === "QUALIFIED" ? "Lead Saved" : "Email Missing",
        message:
          qualificationStatus === "QUALIFIED"
            ? `${lead.companyName} qualified for outreach`
            : `Skipped ${lead.companyName}: ${unreachableReason}`,
        payload: {
          opportunityScore: result.opportunityScore,
          websiteIssues: result.issues,
          scoredBy: result.scoredBy,
        },
      });
      log.info(
        { leadId, qualificationStatus, score: result.opportunityScore, scoredBy: result.scoredBy },
        "lead qualified"
      );
      await syncCampaignRunStats(campaignRunId ?? lead.campaignRunId);
      await maybeAdvanceCampaign(campaignId);
    },
    { connection: createRedisConnection(), concurrency: env.QUALIFY_CONCURRENCY }
  );

  worker.on("failed", (job) => onFinalFailure(job, "qualificationStatus"));
  return worker;
}

async function onFinalFailure(job: Job | undefined, field: "qualificationStatus") {
  if (!job) return;
  const attemptsMax = job.opts.attempts ?? 1;
  if (job.attemptsMade < attemptsMax) return; // will still be retried by BullMQ
  const { leadId, campaignId, campaignRunId } = job.data as { leadId: string; campaignId: string; campaignRunId?: string | null };
  await db
    .update(leads)
    .set({ [field]: "FAILED", lastError: job.failedReason ?? "unknown error", updatedAt: new Date() })
    .where(eq(leads.id, leadId));
  await recordLeadEvent({
    campaignId,
    campaignRunId,
    leadId,
    status: "Error",
    message: job.failedReason ?? "Qualification failed after retries",
  });
  await syncCampaignRunStats(campaignRunId);
  await maybeAdvanceCampaign(campaignId);
}
