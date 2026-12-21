import { Worker, type Job } from "bullmq";
import { and, eq, inArray } from "drizzle-orm";
import { createRedisConnection } from "../lib/redis";
import { logger } from "../lib/logger";
import { db } from "../db/client";
import { campaigns, leads } from "../db/schema";
import { QUEUE_NAMES } from "../queues/names";
import { qualifyQueue } from "../queues/queues";
import { env } from "../lib/env";
import { qualifyWebsiteWithAI } from "../services/aiQualifier";
import { maybeAdvanceCampaign } from "../queues/orchestrator";
import { canRunQualification, enqueueEmailDiscovery, withLeadLock } from "../queues/leadPipeline";
import { deferIfPaused } from "./pauseGuard";
import { recordLeadEvent } from "../services/leadEvents";
import { syncCampaignRunStats } from "../services/campaignRuns";

const log = logger.child({ module: "worker:qualify" });
const LOCK_BUSY_RETRY_MS = 10_000;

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

      const [owner] = await db.select({ status: campaigns.status }).from(campaigns).where(eq(campaigns.id, campaignId));
      if (!owner || owner.status === "FAILED") return;

      const lockResult = await withLeadLock(leadId, "QUALIFICATION", async () => {
        const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
        if (!lead) return;

        const gate = canRunQualification(lead);
        if (!gate.ok) {
          log.info({ leadId, reason: gate.reason }, "qualification skipped by sequential pipeline guard");
          await maybeAdvanceCampaign(campaignId);
          return;
        }

        // Atomic DB claim so duplicate jobs can never execute Qualification twice.
        const [claimed] = await db
          .update(leads)
          .set({
            qualificationStatus: "ANALYZING",
            pipelineCurrentStage: "QUALIFICATION",
            emailDiscoveryStatus: "PENDING",
            emailGenerationStatus: "PENDING",
            emailStatus: "NOT_READY",
            lastError: null,
            failureStage: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(leads.id, leadId),
              eq(leads.scrapeStatus, "SCRAPED"),
              inArray(leads.qualificationStatus, ["PENDING", "ANALYZING"])
            )
          )
          .returning();

        if (!claimed) {
          log.info({ leadId }, "qualification claim lost race; skipping duplicate execution");
          return;
        }

        await recordLeadEvent({
          campaignId,
          campaignRunId,
          leadId,
          status: "Searching",
          message: `Qualifying website for ${claimed.companyName}`,
        });

        if (!claimed.website) {
          const reason = "No website available for qualification";
          await db
            .update(leads)
            .set({
              qualificationStatus: "FAILED",
              pipelineCurrentStage: null,
              lastError: reason,
              failureStage: "AI_ANALYSIS_FAILED",
              updatedAt: new Date(),
            })
            .where(eq(leads.id, leadId));
          await recordLeadEvent({
            campaignId,
            campaignRunId,
            leadId,
            status: "Error",
            message: `Qualification failed for ${claimed.companyName}: ${reason}`,
            payload: { stage: "QUALIFICATION", error: reason },
          });
          await syncCampaignRunStats(campaignRunId ?? claimed.campaignRunId);
          await maybeAdvanceCampaign(campaignId);
          return;
        }

        // Stage 2 ONLY qualifies the website. Email Discovery is strictly Stage 3.
        const result = await qualifyWebsiteWithAI(claimed.website, { leadId, campaignId, campaignRunId });

        // Strict sequential rule: if Qualification fails (AI error or unreachable
        // / unusable site), STOP processing this lead and mark it FAILED.
        // Never skip a failed stage or proceed to Email Discovery.
        if (result.aiError) {
          const reason = `AI qualification failed: ${result.aiError.message}`;
          await db
            .update(leads)
            .set({
              qualificationStatus: "FAILED",
              pipelineCurrentStage: null,
              websiteOpportunityScore: result.opportunityScore,
              websiteIssues: result.issues,
              contactPageUrl: claimed.contactPageUrl ?? result.discoveredContactPageUrl,
              lastError: reason,
              failureStage: "AI_ANALYSIS_FAILED",
              updatedAt: new Date(),
            })
            .where(eq(leads.id, leadId));
          await recordLeadEvent({
            campaignId,
            campaignRunId,
            leadId,
            status: "Error",
            message: `Qualification failed for ${claimed.companyName}: ${result.aiError.message}`,
            payload: { stage: "QUALIFICATION", code: result.aiError.code, scoredBy: result.scoredBy },
          });
          await syncCampaignRunStats(campaignRunId ?? claimed.campaignRunId);
          await maybeAdvanceCampaign(campaignId);
          return;
        }

        if (!result.qualified) {
          const reason = result.issues[0] ?? "Website unreachable or could not be qualified";
          await db
            .update(leads)
            .set({
              qualificationStatus: "FAILED",
              pipelineCurrentStage: null,
              websiteOpportunityScore: result.opportunityScore,
              websiteIssues: result.issues,
              contactPageUrl: claimed.contactPageUrl ?? result.discoveredContactPageUrl,
              lastError: reason,
              failureStage: "AI_ANALYSIS_FAILED",
              updatedAt: new Date(),
            })
            .where(eq(leads.id, leadId));
          await recordLeadEvent({
            campaignId,
            campaignRunId,
            leadId,
            status: "Error",
            message: `Qualification failed for ${claimed.companyName}: ${reason}`,
            payload: { stage: "QUALIFICATION", error: reason },
          });
          await syncCampaignRunStats(campaignRunId ?? claimed.campaignRunId);
          await maybeAdvanceCampaign(campaignId);
          return;
        }

        await db
          .update(leads)
          .set({
            qualificationStatus: "QUALIFIED",
            pipelineCurrentStage: null,
            websiteOpportunityScore: result.opportunityScore,
            websiteIssues: result.issues,
            contactPageUrl: claimed.contactPageUrl ?? result.discoveredContactPageUrl,
            lastError: null,
            failureStage: null,
            updatedAt: new Date(),
          })
          .where(eq(leads.id, leadId));

        await recordLeadEvent({
          campaignId,
          campaignRunId,
          leadId,
          status: "Lead Saved",
          message: `${claimed.companyName} qualified (score ${result.opportunityScore}/10) — queued for Email Discovery`,
          payload: {
            stage: "QUALIFICATION",
            opportunityScore: result.opportunityScore,
            websiteIssues: result.issues,
            scoredBy: result.scoredBy,
          },
        });
        log.info(
          { leadId, qualificationStatus: "QUALIFIED", score: result.opportunityScore, scoredBy: result.scoredBy },
          "lead qualified; handing off to Stage 3 (Email Discovery)"
        );

        await syncCampaignRunStats(campaignRunId ?? claimed.campaignRunId);
        // Strictly hand off to Stage 3 (Email Discovery) for this lead only AFTER Qualification completes.
        await enqueueEmailDiscovery(campaignId, campaignRunId ?? claimed.campaignRunId, leadId);
        await maybeAdvanceCampaign(campaignId);
      });

      if (!lockResult.acquired) {
        await qualifyQueue.add("qualify", job.data, {
          jobId: `${job.id}-lock-${Date.now()}`,
          delay: LOCK_BUSY_RETRY_MS,
        });
      }
    },
    { connection: createRedisConnection(), concurrency: env.QUALIFY_CONCURRENCY }
  );

  worker.on("failed", (job) => onFinalFailure(job));
  return worker;
}

async function onFinalFailure(job: Job | undefined) {
  if (!job) return;
  const attemptsMax = job.opts.attempts ?? 1;
  if (job.attemptsMade < attemptsMax) return; // will still be retried by BullMQ
  const { leadId, campaignId, campaignRunId } = job.data as { leadId: string; campaignId: string; campaignRunId?: string | null };
  await db
    .update(leads)
    .set({
      qualificationStatus: "FAILED",
      pipelineCurrentStage: null,
      failureStage: "AI_ANALYSIS_FAILED",
      lastError: job.failedReason ?? "Qualification failed after retries",
      updatedAt: new Date(),
    })
    .where(eq(leads.id, leadId));
  await recordLeadEvent({
    campaignId,
    campaignRunId,
    leadId,
    status: "Error",
    message: job.failedReason ?? "Qualification failed after retries",
    payload: { stage: "QUALIFICATION" },
  });
  await syncCampaignRunStats(campaignRunId);
  await maybeAdvanceCampaign(campaignId);
}
