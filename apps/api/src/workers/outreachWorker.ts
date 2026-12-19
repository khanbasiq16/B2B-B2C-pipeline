import { UnrecoverableError, Worker, type Job } from "bullmq";
import { createRedisConnection } from "../lib/redis";
import { logger } from "../lib/logger";
import { QUEUE_NAMES } from "../queues/names";
import { outreachGenerateQueue } from "../queues/queues";
import { maybeAdvanceCampaign } from "../queues/orchestrator";
import { generateWhatsAppDraft, markWhatsAppDraftFailed } from "../modules/outreach/service";
import { PitchValidationError, ProfileIncompleteError } from "../modules/outreach/pitch";
import { deferIfPaused } from "./pauseGuard";
import { describeGenerationError } from "./generateWorker";

const log = logger.child({ module: "worker:outreach" });

/** Generates WhatsApp drafts. Drafts wait for review; this worker never sends. */
export function createOutreachWorker() {
  const worker = new Worker(
    QUEUE_NAMES.outreachGenerate,
    async (job: Job) => {
      const { campaignId, leadId } = job.data as { campaignId: string; leadId: string; actor?: string };
      if (await deferIfPaused(outreachGenerateQueue, "whatsapp", job.data, job.id!)) return;
      try {
        await generateWhatsAppDraft(campaignId, leadId, (job.data as { actor?: string }).actor ?? "pipeline");
      } catch (err) {
        const e = err as Error & { status?: number };
        if (err instanceof ProfileIncompleteError || err instanceof PitchValidationError || e.status === 400 || e.status === 404 || e.status === 409) {
          if (e.status !== 409) await markWhatsAppDraftFailed(campaignId, leadId, e.message);
          await maybeAdvanceCampaign(campaignId);
          throw new UnrecoverableError(e.message);
        }
        const d = describeGenerationError(err);
        if (!d.retryable) {
          await markWhatsAppDraftFailed(campaignId, leadId, d.reason);
          await maybeAdvanceCampaign(campaignId);
          throw new UnrecoverableError(d.reason);
        }
        throw err;
      }
      await maybeAdvanceCampaign(campaignId);
    },
    { connection: createRedisConnection(), concurrency: 2 }
  );
  worker.on("failed", (job, err) => {
    if (!job) return;
    const final = err?.name === "UnrecoverableError" || job.attemptsMade >= (job.opts.attempts ?? 1);
    if (!final || err?.name === "UnrecoverableError") return;
    const { campaignId, leadId } = job.data as { campaignId: string; leadId: string };
    markWhatsAppDraftFailed(campaignId, leadId, err.message)
      .then(() => maybeAdvanceCampaign(campaignId))
      .catch((e) => log.error({ err: (e as Error).message }, "failed to record draft failure"));
  });
  return worker;
}
