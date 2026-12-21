import { redis } from "../lib/redis";
import { logger } from "../lib/logger";
import type { campaigns, leads } from "../db/schema";
import { qualifyQueue, websiteCrawlQueue, generateEmailQueue, sendEmailQueue, outreachGenerateQueue } from "./queues";

const log = logger.child({ module: "leadPipeline" });

export type LeadStage =
  | "SCRAPING"
  | "QUALIFICATION"
  | "EMAIL_DISCOVERY"
  | "EMAIL_GENERATION"
  | "EMAIL_DELIVERY";

export type LeadRow = typeof leads.$inferSelect;
export type CampaignRow = typeof campaigns.$inferSelect;

const DEFAULT_LOCK_TTL_MS = 10 * 60 * 1000;

export type LockResult<T> = { acquired: true; value: T } | { acquired: false };

/**
 * Per-lead distributed mutex across ALL pipeline stages and ALL workers.
 * Because the key is scoped to the lead (not the stage), two stages or
 * duplicate jobs for the same lead can never execute concurrently.
 */
export async function withLeadLock<T>(
  leadId: string,
  stage: LeadStage,
  fn: () => Promise<T>,
  ttlMs = DEFAULT_LOCK_TTL_MS
): Promise<LockResult<T>> {
  const key = `lead-pipeline-lock:${leadId}`;
  const token = `${stage}:${process.pid}:${Date.now()}:${Math.random()}`;
  const ok = await redis.set(key, token, "PX", ttlMs, "NX");
  if (!ok) {
    log.info({ leadId, stage }, "lead is already being processed by another stage/worker; skipping duplicate run");
    return { acquired: false };
  }
  try {
    const value = await fn();
    return { acquired: true, value };
  } finally {
    await redis
      .eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        1,
        key,
        token
      )
      .catch(() => undefined);
  }
}

export function canRunQualification(lead: Pick<LeadRow, "scrapeStatus" | "qualificationStatus">): { ok: boolean; reason?: string } {
  if (lead.scrapeStatus !== "SCRAPED") {
    return { ok: false, reason: `Stage 1 (Lead Scraping) must complete first (current: ${lead.scrapeStatus})` };
  }
  if (!["PENDING", "ANALYZING"].includes(lead.qualificationStatus)) {
    return { ok: false, reason: `Qualification is already ${lead.qualificationStatus}` };
  }
  return { ok: true };
}

export function canRunEmailDiscovery(
  lead: Pick<LeadRow, "scrapeStatus" | "qualificationStatus" | "emailDiscoveryStatus">
): { ok: boolean; reason?: string } {
  if (lead.scrapeStatus !== "SCRAPED") {
    return { ok: false, reason: `Stage 1 (Lead Scraping) must complete first (current: ${lead.scrapeStatus})` };
  }
  if (lead.qualificationStatus !== "QUALIFIED") {
    return { ok: false, reason: `Stage 2 (Qualification) must complete successfully first (current: ${lead.qualificationStatus})` };
  }
  if (!["PENDING", "IN_PROGRESS"].includes(lead.emailDiscoveryStatus)) {
    return { ok: false, reason: `Email Discovery is already ${lead.emailDiscoveryStatus}` };
  }
  return { ok: true };
}

export function canRunEmailGeneration(
  lead: Pick<LeadRow, "scrapeStatus" | "qualificationStatus" | "emailDiscoveryStatus" | "emailGenerationStatus" | "emailStatus" | "email">
): { ok: boolean; reason?: string } {
  if (lead.scrapeStatus !== "SCRAPED") {
    return { ok: false, reason: `Stage 1 (Lead Scraping) must complete first (current: ${lead.scrapeStatus})` };
  }
  if (lead.qualificationStatus !== "QUALIFIED") {
    return { ok: false, reason: `Stage 2 (Qualification) must complete successfully first (current: ${lead.qualificationStatus})` };
  }
  if (lead.emailDiscoveryStatus !== "COMPLETED") {
    return { ok: false, reason: `Stage 3 (Email Discovery) must complete successfully first (current: ${lead.emailDiscoveryStatus})` };
  }
  if (!lead.email) {
    return { ok: false, reason: "Lead has no discovered email address" };
  }
  if (!["PENDING", "IN_PROGRESS"].includes(lead.emailGenerationStatus) && lead.emailStatus !== "NOT_READY") {
    return { ok: false, reason: `AI Email Generation is already ${lead.emailGenerationStatus}` };
  }
  return { ok: true };
}

export function canRunEmailDelivery(
  lead: Pick<
    LeadRow,
    | "scrapeStatus"
    | "qualificationStatus"
    | "emailDiscoveryStatus"
    | "emailGenerationStatus"
    | "emailStatus"
    | "emailReview"
    | "email"
    | "emailSubject"
    | "emailBody"
  >,
  campaign: Pick<CampaignRow, "requireApproval" | "status">
): { ok: boolean; reason?: string } {
  if (campaign.status === "FAILED") {
    return { ok: false, reason: "Campaign is stopped" };
  }
  if (lead.scrapeStatus !== "SCRAPED") {
    return { ok: false, reason: `Stage 1 (Lead Scraping) must complete first (current: ${lead.scrapeStatus})` };
  }
  if (lead.qualificationStatus !== "QUALIFIED") {
    return { ok: false, reason: `Stage 2 (Qualification) must complete successfully first (current: ${lead.qualificationStatus})` };
  }
  if (lead.emailDiscoveryStatus !== "COMPLETED") {
    return { ok: false, reason: `Stage 3 (Email Discovery) must complete successfully first (current: ${lead.emailDiscoveryStatus})` };
  }
  if (lead.emailGenerationStatus !== "COMPLETED" || !lead.emailSubject || !lead.emailBody) {
    return { ok: false, reason: `Stage 4 (AI Email Generation) must complete successfully first (current: ${lead.emailGenerationStatus})` };
  }
  if (!lead.email) {
    return { ok: false, reason: "Lead has no email address" };
  }
  if (!["READY", "QUEUED", "SENDING"].includes(lead.emailStatus)) {
    return { ok: false, reason: `Email is not ready for delivery (current: ${lead.emailStatus})` };
  }
  if (campaign.requireApproval && lead.emailReview !== "APPROVED" && lead.emailStatus !== "SENDING") {
    return { ok: false, reason: "Email is awaiting manual approval" };
  }
  return { ok: true };
}

export async function enqueueQualification(
  campaignId: string,
  campaignRunId: string | null | undefined,
  leadId: string,
  suffix?: string
) {
  const jobId = `qualify-${leadId}-${campaignRunId ?? "legacy"}${suffix ? `-${suffix}` : ""}`;
  await qualifyQueue.add("qualify", { campaignId, campaignRunId: campaignRunId ?? null, leadId }, { jobId });
}

export async function enqueueEmailDiscovery(
  campaignId: string,
  campaignRunId: string | null | undefined,
  leadId: string,
  suffix?: string
) {
  const jobId = `email-discovery-${leadId}-${campaignRunId ?? "legacy"}${suffix ? `-${suffix}` : ""}`;
  await websiteCrawlQueue.add("email-discovery", { campaignId, campaignRunId: campaignRunId ?? null, leadId }, { jobId });
}

export async function enqueueEmailGeneration(
  campaignId: string,
  campaignRunId: string | null | undefined,
  leadId: string,
  opts: { sendAfterGenerate?: boolean; suffix?: string } = {}
) {
  const jobId = `generate-${leadId}-${campaignRunId ?? "legacy"}${opts.suffix ? `-${opts.suffix}` : ""}`;
  await generateEmailQueue.add(
    "generate",
    {
      campaignId,
      campaignRunId: campaignRunId ?? null,
      leadId,
      ...(opts.sendAfterGenerate ? { sendAfterGenerate: true } : {}),
    },
    { jobId }
  );
}

export async function enqueueWhatsAppDraft(
  campaignId: string,
  campaignRunId: string | null | undefined,
  leadId: string,
  suffix?: string
) {
  const jobId = `wa-draft-${leadId}-${campaignRunId ?? "legacy"}${suffix ? `-${suffix}` : ""}`;
  await outreachGenerateQueue.add(
    "whatsapp",
    { campaignId, campaignRunId: campaignRunId ?? null, leadId, channel: "WHATSAPP" },
    { jobId }
  );
}

export async function enqueueEmailDelivery(
  campaignId: string,
  campaignRunId: string | null | undefined,
  leadId: string,
  opts: { suffix?: string; delay?: number } = {}
) {
  const jobId = `send-${leadId}-${campaignRunId ?? "legacy"}${opts.suffix ? `-${opts.suffix}` : ""}`;
  await sendEmailQueue.add(
    "send",
    { campaignId, campaignRunId: campaignRunId ?? null, leadId },
    { jobId, ...(opts.delay ? { delay: opts.delay } : {}) }
  );
}
