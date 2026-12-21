import { Router, type Request, type Response } from "express";
import { and, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client";
import { campaigns, leads } from "../db/schema";
import { logger } from "../lib/logger";
import { redis } from "../lib/redis";
import { rateLimit } from "../middleware/rateLimit";
import { outreachGenerateQueue, generateEmailQueue } from "../queues/queues";
import { ProfileIncompleteError, PitchValidationError } from "../modules/outreach/pitch";
import {
  campaignOutreachStats,
  editEmail,
  editWhatsApp,
  generateWhatsAppDraft,
  listReviewItems,
  queueApprovedWhatsApp,
  reviewEmails,
  reviewWhatsApp,
  whatsappEligibility,
  whatsappEnabled,
} from "../modules/outreach/service";

const log = logger.child({ module: "routes:outreach" });
const actor = (req: Request) => ((req as any).session?.user as string | undefined) ?? "api-token";
const writeLimiter = rateLimit({ redis, name: "outreach-write", windowMs: 60_000, max: 60, key: actor });
const aiLimiter = rateLimit({ redis, name: "outreach-ai", windowMs: 60_000, max: 20, key: actor });

function fail(res: Response, err: unknown) {
  if (err instanceof ProfileIncompleteError) return res.status(422).json({ error: err.message, missing: err.missing });
  if (err instanceof PitchValidationError) return res.status(422).json({ error: err.message, problems: err.problems });
  const e = err as Error & { status?: number };
  if (e.status && e.status < 500) return res.status(e.status).json({ error: e.message });
  log.error({ err: e.message }, "outreach route failed");
  res.status(500).json({ error: e.message || "internal server error" });
}

/** Mounted at /api/campaigns/:id/outreach */
export const outreachRouter = Router({ mergeParams: true });

async function campaignOr404(req: Request, res: Response) {
  const [c] = await db.select().from(campaigns).where(eq(campaigns.id, (req.params as { id: string }).id));
  if (!c) res.status(404).json({ error: "campaign not found" });
  return c ?? null;
}

outreachRouter.get("/stats", async (req, res) => {
  const c = await campaignOr404(req, res);
  if (!c) return;
  res.json({ channel: c.channel, requireApproval: c.requireApproval, testMode: c.testMode, stats: await campaignOutreachStats(c.id) });
});

outreachRouter.get("/review", async (req, res) => {
  const c = await campaignOr404(req, res);
  if (!c) return;
  const q = z
    .object({
      channel: z.enum(["EMAIL", "WHATSAPP"]).optional(),
      status: z.string().trim().max(20).optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50),
      offset: z.coerce.number().int().min(0).default(0),
    })
    .safeParse(req.query);
  if (!q.success) return res.status(400).json({ error: "invalid query" });
  res.json(await listReviewItems(c.id, q.data));
});

outreachRouter.get("/whatsapp/eligibility", async (req, res) => {
  const c = await campaignOr404(req, res);
  if (!c) return;
  res.json({ leads: await whatsappEligibility(c.id) });
});

const reviewSchema = z.object({
  action: z.enum(["approve", "reject"]),
  reason: z.string().trim().max(500).nullish(),
  email: z.array(z.string().min(1)).max(1000).default([]),
  whatsapp: z.array(z.string().min(1)).max(1000).default([]),
  /** Apply to every item waiting for review in this campaign. */
  allPending: z.boolean().default(false),
});

outreachRouter.post("/review", writeLimiter, async (req, res) => {
  try {
    const c = await campaignOr404(req, res);
    if (!c) return;
    const parsed = reviewSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid input" });
    let { email, whatsapp } = parsed.data;
    if (parsed.data.allPending) {
      const pending = await listReviewItems(c.id, { status: "PENDING", limit: 1000, offset: 0 });
      email = (pending.email as { leadId: string }[]).map((x) => x.leadId);
      whatsapp = (pending.whatsapp as { id: string }[]).map((x) => x.id);
    }
    const who = actor(req);
    const e = await reviewEmails(c.id, email, parsed.data.action, who, parsed.data.reason);
    const w = await reviewWhatsApp(c.id, whatsapp, parsed.data.action, who, parsed.data.reason);
    log.info({ campaignId: c.id, action: parsed.data.action, email: e.updated, whatsapp: w.updated, by: who }, "outreach reviewed");
    res.json({ email: e, whatsapp: w });
  } catch (err) {
    fail(res, err);
  }
});

outreachRouter.patch("/email/:leadId", writeLimiter, async (req, res) => {
  try {
    const parsed = z.object({ subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(8000) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "subject and body are required" });
    await editEmail((req.params as { id: string }).id, req.params.leadId, parsed.data.subject, parsed.data.body, actor(req));
    res.json({ ok: true });
  } catch (err) {
    fail(res, err);
  }
});

outreachRouter.patch("/whatsapp/:messageId", writeLimiter, async (req, res) => {
  try {
    const parsed = z.object({ body: z.string().trim().min(1).max(1000) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "body is required (max 1000 characters)" });
    await editWhatsApp((req.params as { id: string }).id, req.params.messageId, parsed.data.body, actor(req));
    res.json({ ok: true });
  } catch (err) {
    fail(res, err);
  }
});

/** Regenerate one draft now (synchronous, so the reviewer sees the result). */
outreachRouter.post("/regenerate", aiLimiter, async (req, res) => {
  try {
    const c = await campaignOr404(req, res);
    if (!c) return;
    const parsed = z.object({ channel: z.enum(["EMAIL", "WHATSAPP"]), leadId: z.string().min(1) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "channel and leadId are required" });
    if (parsed.data.channel === "WHATSAPP") {
      const message = await generateWhatsAppDraft(c.id, parsed.data.leadId, actor(req));
      return res.json({ message });
    }
    const [lead] = await db.select().from(leads).where(and(eq(leads.id, parsed.data.leadId), eq(leads.campaignId, c.id)));
    if (!lead) return res.status(404).json({ error: "lead not found" });
    if (lead.qualificationStatus !== "QUALIFIED") {
      return res.status(409).json({ error: `Stage 2 (Qualification) must complete successfully first (current: ${lead.qualificationStatus})` });
    }
    if (lead.emailDiscoveryStatus !== "COMPLETED") {
      return res.status(409).json({ error: `Stage 3 (Email Discovery) must complete successfully first (current: ${lead.emailDiscoveryStatus})` });
    }
    if (!["READY", "FAILED", "NOT_READY"].includes(lead.emailStatus)) return res.status(409).json({ error: `email is ${lead.emailStatus}; it can't be regenerated` });
    await db
      .update(leads)
      .set({
        emailGenerationStatus: "PENDING",
        emailGenerationError: null,
        emailStatus: "NOT_READY",
        emailReview: null,
        pipelineCurrentStage: null,
        updatedAt: new Date(),
      })
      .where(eq(leads.id, lead.id));
    await generateEmailQueue.add("generate", { campaignId: c.id, campaignRunId: lead.campaignRunId, leadId: lead.id }, { jobId: `generate-${lead.id}-regen-${Date.now()}` });
    res.status(202).json({ queued: true });
  } catch (err) {
    fail(res, err);
  }
});

/** Generate WhatsApp drafts for every lead with a published WhatsApp number that has none yet. Never sends. */
outreachRouter.post("/whatsapp/generate", aiLimiter, async (req, res) => {
  try {
    const c = await campaignOr404(req, res);
    if (!c) return;
    if (!whatsappEnabled(c)) return res.status(400).json({ error: "this campaign has no WhatsApp channel" });
    const rows = await db.select({ id: leads.id, campaignRunId: leads.campaignRunId }).from(leads).where(and(eq(leads.campaignId, c.id), isNotNull(leads.whatsapp)));
    for (const r of rows) {
      await outreachGenerateQueue.add("whatsapp", { campaignId: c.id, campaignRunId: r.campaignRunId, leadId: r.id, channel: "WHATSAPP", actor: actor(req) }, { jobId: `wa-draft-${r.id}-manual-${Date.now()}` });
    }
    res.status(202).json({ queued: rows.length });
  } catch (err) {
    fail(res, err);
  }
});

/** Queue the approved WhatsApp messages (consented recipients only). */
outreachRouter.post("/whatsapp/send", writeLimiter, async (req, res) => {
  try {
    const c = await campaignOr404(req, res);
    if (!c) return;
    const parsed = z.object({ confirm: z.literal(true) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "confirm: true is required to queue WhatsApp messages" });
    res.json(await queueApprovedWhatsApp(c.id, actor(req)));
  } catch (err) {
    fail(res, err);
  }
});
