import { Router } from "express";
import { eq } from "drizzle-orm";
import { db } from "../db/client";
import { leads, campaigns, emailEvents } from "../db/schema";
import { verifyUnsubscribeToken } from "../lib/unsubscribeToken";
import { unsubscribeLead } from "../email/send";
import { logger } from "../lib/logger";
import { syncCampaignRunStats } from "../services/campaignRuns";

const log = logger.child({ module: "routes:public" });
export const publicRouter = Router();

// Public, unauthenticated by design — this is the link recipients click.
publicRouter.get("/unsubscribe/:token", async (req, res) => {
  const leadId = verifyUnsubscribeToken(req.params.token);
  if (!leadId) return res.status(400).send("Invalid or expired unsubscribe link.");
  const ok = await unsubscribeLead(leadId);
  if (!ok) return res.status(404).send("Lead not found.");
  res.send(
    "<html><body style='font-family: sans-serif; max-width: 480px; margin: 60px auto;'>" +
      "<h2>You've been unsubscribed</h2><p>You will not receive any further emails from us.</p>" +
      "</body></html>"
  );
});

/**
 * Provider inbound event webhooks (bounce/complaint/open/click/reply).
 * NOTE: signature verification is provider-specific and requires that
 * provider's live signing secret to implement/test correctly — wire up
 * the relevant verification (SES/SNS message signing, SendGrid's
 * X-Twilio-Email-Event-Webhook-Signature, Mailgun's HMAC, Resend's Svix
 * signature) before exposing this publicly in real production use.
 */
publicRouter.post("/webhooks/email/:provider", async (req, res) => {
  const provider = req.params.provider;
  const events = normalizeProviderEvents(provider, req.body);

  for (const evt of events) {
    if (!evt.providerMessageId && !evt.email) continue;

    const lead = evt.email
      ? (await db.select().from(leads).where(eq(leads.email, evt.email)).limit(1))[0]
      : undefined;
    if (!lead) continue;

    await db.insert(emailEvents).values({
      leadId: lead.id,
      type: evt.type,
      providerMessageId: evt.providerMessageId,
      payload: evt.raw,
    });

    const update: Record<string, unknown> = { updatedAt: new Date() };
    if (evt.type === "OPENED") update.emailOpenedAt = new Date();
    if (evt.type === "CLICKED") update.emailClickedAt = new Date();
    if (evt.type === "REPLIED") {
      update.emailRepliedAt = new Date();
      update.emailStatus = "REPLIED";
    }
    if (evt.type === "BOUNCED" || evt.type === "COMPLAINED") {
      update.unsubscribeStatus = true;
      update.emailStatus = "UNSUBSCRIBED";
    }
    await db.update(leads).set(update).where(eq(leads.id, lead.id));

    if (evt.type === "REPLIED") {
      const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, lead.campaignId));
      if (campaign) {
        await db.update(campaigns).set({ replies: campaign.replies + 1, updatedAt: new Date() }).where(eq(campaigns.id, campaign.id));
      }
    }
    await syncCampaignRunStats(lead.campaignRunId);
  }

  res.json({ ok: true, processed: events.length });
});

interface NormalizedEvent {
  type: "OPENED" | "CLICKED" | "BOUNCED" | "COMPLAINED" | "REPLIED";
  email?: string;
  providerMessageId?: string;
  raw: unknown;
}

function isNormalizedEvent(e: Partial<NormalizedEvent>): e is NormalizedEvent {
  return e.type !== undefined;
}

function normalizeProviderEvents(provider: string, body: unknown): NormalizedEvent[] {
  try {
    if (provider === "sendgrid" && Array.isArray(body)) {
      const candidates: Partial<NormalizedEvent>[] = body.map((e: any) => ({
        type: mapEventType(e.event),
        email: e.email,
        providerMessageId: e.sg_message_id,
        raw: e,
      }));
      return candidates.filter(isNormalizedEvent);
    }
    if (provider === "mailgun") {
      const e = (body as any)["event-data"] ?? body;
      const candidate: Partial<NormalizedEvent> = {
        type: mapEventType(e.event),
        email: e.recipient,
        providerMessageId: e.message?.headers?.["message-id"],
        raw: e,
      };
      return [candidate].filter(isNormalizedEvent);
    }
    if (provider === "resend") {
      const e = (body as any).data ?? body;
      const candidate: Partial<NormalizedEvent> = {
        type: mapEventType((body as any).type),
        email: e.to?.[0],
        providerMessageId: e.email_id,
        raw: body,
      };
      return [candidate].filter(isNormalizedEvent);
    }
    log.warn({ provider }, "unrecognized webhook provider, ignoring payload shape");
    return [];
  } catch (err) {
    log.error({ provider, err: (err as Error).message }, "failed to normalize webhook payload");
    return [];
  }
}

function mapEventType(raw: string | undefined): NormalizedEvent["type"] | undefined {
  const v = (raw ?? "").toLowerCase();
  if (v.includes("open")) return "OPENED";
  if (v.includes("click")) return "CLICKED";
  if (v.includes("bounce")) return "BOUNCED";
  if (v.includes("complain") || v.includes("spam")) return "COMPLAINED";
  if (v.includes("reply")) return "REPLIED";
  return undefined;
}
