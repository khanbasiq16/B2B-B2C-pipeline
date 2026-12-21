import { Worker, type Job } from "bullmq";
import { and, eq, inArray, or } from "drizzle-orm";
import { createRedisConnection } from "../lib/redis";
import { logger } from "../lib/logger";
import { env } from "../lib/env";
import { db } from "../db/client";
import { campaigns, leads, suppressionEntries } from "../db/schema";
import { QUEUE_NAMES } from "../queues/names";
import { websiteCrawlQueue } from "../queues/queues";
import { maybeAdvanceCampaign } from "../queues/orchestrator";
import {
  canRunEmailDiscovery,
  enqueueEmailGeneration,
  enqueueWhatsAppDraft,
  withLeadLock,
} from "../queues/leadPipeline";
import { crawlLead, DomainBusyError } from "../modules/discovery/crawler/crawlLead";
import { isSyntaxValid, normalizeEmailAddress } from "../modules/leadDatabase/emailValidation";
import { recordLeadEvent } from "../services/leadEvents";
import { syncCampaignRunStats } from "../services/campaignRuns";
import { deferIfPaused } from "./pauseGuard";

const log = logger.child({ module: "worker:emailDiscovery" });
const DOMAIN_BUSY_RETRY_MS = 20_000;
const LOCK_BUSY_RETRY_MS = 10_000;

interface EmailDiscoveryJobData {
  campaignId: string;
  campaignRunId?: string | null;
  leadId: string;
}

async function isSuppressed(email: string | null, domain: string | null): Promise<boolean> {
  if (!email && !domain) return false;
  const conds = [];
  if (email) conds.push(eq(suppressionEntries.email, email));
  if (domain) conds.push(eq(suppressionEntries.domain, domain));
  const found = await db
    .select({ id: suppressionEntries.id })
    .from(suppressionEntries)
    .where(or(...conds))
    .limit(1);
  return found.length > 0;
}

async function markDiscoveryFailed(
  leadId: string,
  campaignId: string,
  campaignRunId: string | null | undefined,
  companyName: string,
  reason: string
) {
  await db
    .update(leads)
    .set({
      emailDiscoveryStatus: "FAILED",
      emailDiscoveryError: reason,
      pipelineCurrentStage: null,
      failureStage: "EMAIL_DISCOVERY_FAILED",
      lastError: reason,
      updatedAt: new Date(),
    })
    .where(eq(leads.id, leadId));
  await recordLeadEvent({
    campaignId,
    campaignRunId,
    leadId,
    status: "Email Missing",
    message: `Email Discovery failed for ${companyName}: ${reason}`,
    payload: { stage: "EMAIL_DISCOVERY", error: reason },
  });
  await syncCampaignRunStats(campaignRunId);
  await maybeAdvanceCampaign(campaignId);
}

async function markLeadFailedOnFinalAttempt(job: Job | undefined) {
  if (!job) return;
  if (job.attemptsMade < (job.opts.attempts ?? 1)) return;
  const { campaignId, campaignRunId, leadId } = job.data as EmailDiscoveryJobData;
  const reason = job.failedReason ?? "Email discovery failed after retries";
  await db
    .update(leads)
    .set({
      emailDiscoveryStatus: "FAILED",
      emailDiscoveryError: reason,
      pipelineCurrentStage: null,
      failureStage: "EMAIL_DISCOVERY_FAILED",
      lastError: reason,
      updatedAt: new Date(),
    })
    .where(eq(leads.id, leadId));
  await recordLeadEvent({
    campaignId,
    campaignRunId,
    leadId,
    status: "Error",
    message: `Email Discovery failed: ${reason}`,
    payload: { stage: "EMAIL_DISCOVERY", error: reason },
  });
  await syncCampaignRunStats(campaignRunId);
  await maybeAdvanceCampaign(campaignId);
}

/**
 * Stage 3: Email Discovery.
 * Executes strictly AFTER Stage 1 (Lead Scraping) and Stage 2 (Qualification)
 * have both completed successfully. Never overwrites scrapeStatus.
 * On success, hands off strictly to Stage 4 (AI Email Generation).
 * On failure, stops processing this lead and marks emailDiscoveryStatus = FAILED.
 */
export function createWebsiteCrawlWorker() {
  const worker = new Worker(
    QUEUE_NAMES.websiteCrawl,
    async (job) => {
      const data = job.data as EmailDiscoveryJobData;
      if (await deferIfPaused(websiteCrawlQueue, "email-discovery", job.data, job.id!)) return;

      const [campaign] = await db
        .select({ status: campaigns.status, channel: campaigns.channel })
        .from(campaigns)
        .where(eq(campaigns.id, data.campaignId));
      if (!campaign || campaign.status === "FAILED") return; // stopped or deleted

      const lockResult = await withLeadLock(data.leadId, "EMAIL_DISCOVERY", async () => {
        const [existing] = await db.select().from(leads).where(eq(leads.id, data.leadId));
        if (!existing) return;

        const gate = canRunEmailDiscovery(existing);
        if (!gate.ok) {
          log.info({ leadId: data.leadId, reason: gate.reason }, "email discovery blocked by sequential pipeline guard");
          await maybeAdvanceCampaign(data.campaignId);
          return;
        }

        // Atomic DB claim so duplicate jobs cannot run Email Discovery simultaneously.
        const [claimed] = await db
          .update(leads)
          .set({
            emailDiscoveryStatus: "IN_PROGRESS",
            emailDiscoveryError: null,
            pipelineCurrentStage: "EMAIL_DISCOVERY",
            lastError: null,
            failureStage: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(leads.id, data.leadId),
              eq(leads.scrapeStatus, "SCRAPED"),
              eq(leads.qualificationStatus, "QUALIFIED"),
              inArray(leads.emailDiscoveryStatus, ["PENDING", "IN_PROGRESS"])
            )
          )
          .returning();

        if (!claimed) {
          log.info({ leadId: data.leadId }, "email discovery claim lost race; skipping duplicate execution");
          return;
        }

        const runId = data.campaignRunId ?? claimed.campaignRunId;
        await recordLeadEvent({
          campaignId: data.campaignId,
          campaignRunId: runId,
          leadId: claimed.id,
          status: "Searching",
          message: `Discovering contact email for ${claimed.companyName}`,
          payload: { stage: "EMAIL_DISCOVERY" },
        });

        const channel = campaign.channel ?? "EMAIL";
        let currentLead = claimed;

        // Crawl the website if we don't yet have the needed contact address.
        const needsEmailCrawl = channel !== "WHATSAPP" && !currentLead.email && Boolean(currentLead.website);
        const needsWhatsAppCrawl = channel === "WHATSAPP" && !currentLead.whatsapp && Boolean(currentLead.website);
        if (needsEmailCrawl || needsWhatsAppCrawl) {
          try {
            await crawlLead(claimed.id, { updateScrapeStatus: false });
          } catch (err) {
            if (err instanceof DomainBusyError) {
              // Reset back to PENDING while deferred so the state remains honest.
              await db
                .update(leads)
                .set({ emailDiscoveryStatus: "PENDING", pipelineCurrentStage: null, updatedAt: new Date() })
                .where(eq(leads.id, claimed.id));
              await websiteCrawlQueue.add("email-discovery", data, {
                jobId: `${job.id}-busy-${Date.now()}`,
                delay: DOMAIN_BUSY_RETRY_MS,
              });
              return;
            }
            throw err;
          }
          const [refreshed] = await db.select().from(leads).where(eq(leads.id, claimed.id));
          if (refreshed) currentLead = refreshed;
        }

        let normalizedEmail = currentLead.email ? normalizeEmailAddress(currentLead.email) : null;
        if (normalizedEmail && !isSyntaxValid(normalizedEmail)) {
          log.warn({ leadId: claimed.id, email: normalizedEmail }, "discovered email failed syntax check");
          normalizedEmail = null;
        }
        if (normalizedEmail && (await isSuppressed(normalizedEmail, currentLead.domain))) {
          await markDiscoveryFailed(claimed.id, data.campaignId, runId, currentLead.companyName, `Email ${normalizedEmail} is suppressed or unsubscribed`);
          return;
        }

        const hasEmail = Boolean(normalizedEmail);
        const hasWhatsApp = Boolean(currentLead.whatsapp);
        const reachable =
          channel === "WHATSAPP" ? hasWhatsApp : channel === "MULTI_CHANNEL" ? hasEmail || hasWhatsApp : hasEmail;

        if (!reachable) {
          const reason =
            channel === "WHATSAPP"
              ? "No published WhatsApp number found"
              : channel === "MULTI_CHANNEL"
                ? "No public email or WhatsApp number found"
                : "No public email address found";
          await markDiscoveryFailed(claimed.id, data.campaignId, runId, currentLead.companyName, reason);
          return;
        }

        await db
          .update(leads)
          .set({
            ...(normalizedEmail ? { email: normalizedEmail } : {}),
            emailDiscoveryStatus: "COMPLETED",
            emailDiscoveryCompletedAt: new Date(),
            emailDiscoveryError: null,
            pipelineCurrentStage: null,
            lastError: null,
            failureStage: null,
            updatedAt: new Date(),
          })
          .where(eq(leads.id, claimed.id));

        await recordLeadEvent({
          campaignId: data.campaignId,
          campaignRunId: runId,
          leadId: claimed.id,
          status: "Email Found",
          message: normalizedEmail
            ? `Email discovered: ${normalizedEmail}`
            : `WhatsApp contact confirmed: ${currentLead.whatsapp}`,
          payload: { stage: "EMAIL_DISCOVERY", email: normalizedEmail, whatsapp: currentLead.whatsapp },
        });
        log.info(
          { leadId: claimed.id, email: normalizedEmail, whatsapp: currentLead.whatsapp },
          "email discovery completed; handing off to Stage 4 (AI Email Generation)"
        );

        await syncCampaignRunStats(runId);

        // Strictly hand off to Stage 4 for this lead only AFTER Email Discovery completes.
        if (channel !== "WHATSAPP" && normalizedEmail) {
          await enqueueEmailGeneration(data.campaignId, runId, claimed.id);
        }
        if ((channel === "WHATSAPP" || channel === "MULTI_CHANNEL") && hasWhatsApp) {
          await enqueueWhatsAppDraft(data.campaignId, runId, claimed.id);
        }
        await maybeAdvanceCampaign(data.campaignId);
      });

      if (!lockResult.acquired) {
        await websiteCrawlQueue.add("email-discovery", data, {
          jobId: `${job.id}-lock-${Date.now()}`,
          delay: LOCK_BUSY_RETRY_MS,
        });
      }
    },
    { connection: createRedisConnection(), concurrency: env.CRAWLER_CONCURRENCY }
  );

  worker.on("failed", (job) => {
    markLeadFailedOnFinalAttempt(job).catch((err) => log.error({ err }, "failed to record email discovery failure"));
  });
  return worker;
}
