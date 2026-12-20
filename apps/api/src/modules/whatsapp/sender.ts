import { eq, sql } from "drizzle-orm";
import { db } from "../../db/client";
import { campaigns, messageDeliveryEvents, outreachMessages, whatsappAccounts } from "../../db/schema";
import { env } from "../../lib/env";
import { logger } from "../../lib/logger";
import { redis } from "../../lib/redis";
import { consentState } from "./consent";
import { contentProblems, dailyKey, linkedSince, msUntilSendWindow, recentUnansweredMessage, recordSendResult, warmupCap, withOptOutLine } from "./guardrails";
import { enqueueWhatsAppSend } from "./sendQueue";
import { NotConnectedError, PermanentSendError, type WhatsAppProvider } from "./types";

const log = logger.child({ module: "whatsapp:send" });

function msUntilNextUtcMidnight() {
  const n = new Date();
  return Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + 1) - n.getTime();
}

async function event(messageId: string, status: string, detail: Record<string, unknown> = {}) {
  await db.insert(messageDeliveryEvents).values({ messageId, status, detail });
}

async function finish(messageId: string, set: Partial<typeof outreachMessages.$inferInsert>) {
  await db.update(outreachMessages).set({ ...set, updatedAt: new Date() }).where(eq(outreachMessages.id, messageId));
}

export type SendOutcome = "sent" | "test_sent" | "skipped" | "deferred" | "failed";

/**
 * Sends one approved WhatsApp message. Safety checks run again here, at send
 * time: campaign state, recorded consent, the daily cap, TEST mode. A message
 * is never sent twice: a crash between the provider call and the DB write
 * leaves it SENDING, and a SENDING message is failed, not retried.
 */
export async function processWhatsAppSend(messageId: string, provider: WhatsAppProvider, opts: { isFinalAttempt?: boolean } = {}): Promise<SendOutcome> {
  const [msg] = await db.select().from(outreachMessages).where(eq(outreachMessages.id, messageId));
  if (!msg || msg.channel !== "WHATSAPP") return "skipped";
  if (msg.status === "SENDING") {
    await finish(msg.id, { status: "FAILED", failedAt: new Date(), error: "Send outcome unknown (worker stopped mid-send); not retried to avoid a duplicate message" });
    await event(msg.id, "FAILED", { reason: "interrupted" });
    return "failed";
  }
  if (msg.status !== "QUEUED") return "skipped";
  const accountId = msg.whatsappAccountId;
  if (!accountId || !msg.recipient) {
    await finish(msg.id, { status: "FAILED", failedAt: new Date(), error: "No WhatsApp account or recipient" });
    return "failed";
  }

  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, msg.campaignId));
  if (!campaign || campaign.status === "FAILED") {
    await finish(msg.id, { status: "FAILED", failedAt: new Date(), error: "Campaign stopped" });
    return "failed";
  }
  if (campaign.status === "PAUSED") {
    await enqueueWhatsAppSend(accountId, msg.id, 60_000);
    return "deferred";
  }

  const consent = await consentState("WHATSAPP", msg.recipient);
  if (consent !== "OPTED_IN") {
    await finish(msg.id, { status: consent === "OPTED_OUT" ? "OPTED_OUT" : "FAILED", failedAt: new Date(), error: consent === "OPTED_OUT" ? "Recipient opted out" : "No recorded consent for this number" });
    await event(msg.id, "BLOCKED", { consent });
    return "skipped";
  }

  // Guardrail: content that gets messages reported is not sent at all (fix the draft and approve it again).
  const problems = contentProblems(msg.body);
  if (problems.length) {
    await finish(msg.id, { status: "FAILED", failedAt: new Date(), error: `Blocked by sending guardrail: the message ${problems.join("; ")}` });
    await event(msg.id, "BLOCKED", { guardrail: "content", problems });
    return "skipped";
  }

  if (campaign.testMode) {
    await finish(msg.id, { status: "TEST_SENT", testSend: true, sentAt: new Date(), error: null });
    await event(msg.id, "TEST_SENT", { note: "TEST mode: nothing was sent to WhatsApp" });
    return "test_sent";
  }

  // ---- Sending guardrails (see guardrails.ts): fewer messages, stop early, never repeat unanswered ----
  const [account] = await db.select().from(whatsappAccounts).where(eq(whatsappAccounts.id, accountId));
  if (account?.sendingPausedAt) {
    await enqueueWhatsAppSend(accountId, msg.id, 30 * 60_000);
    await event(msg.id, "DEFERRED", { guardrail: "paused", reason: account.sendingPausedReason });
    return "deferred";
  }
  const previous = await recentUnansweredMessage(msg.recipient, msg.id);
  if (previous) {
    const error = `Not sent: this number already got a message on ${previous.sentAt?.toISOString().slice(0, 10) ?? "recently"} and has not replied (wait ${env.WHATSAPP_RECIPIENT_COOLDOWN_DAYS} days or until they reply)`;
    await finish(msg.id, { status: "FAILED", failedAt: new Date(), error });
    await event(msg.id, "BLOCKED", { guardrail: "recipient_cooldown", previousMessageId: previous.id });
    return "skipped";
  }
  const wait = msUntilSendWindow(msg.recipient);
  if (wait > 0) {
    await enqueueWhatsAppSend(accountId, msg.id, wait);
    await event(msg.id, "DEFERRED", { guardrail: "local_hours", window: env.WHATSAPP_SEND_WINDOW, waitMinutes: Math.round(wait / 60_000) });
    return "deferred";
  }
  const cap = account ? warmupCap(await linkedSince(account)).cap : env.WHATSAPP_MAX_PER_DAY;
  const count = Number((await redis.get(dailyKey(accountId))) ?? 0);
  if (count >= cap) {
    await enqueueWhatsAppSend(accountId, msg.id, msUntilNextUtcMidnight());
    await event(msg.id, "DEFERRED", { guardrail: "daily_cap", cap, warmup: cap < env.WHATSAPP_MAX_PER_DAY });
    return "deferred";
  }

  await finish(msg.id, { status: "SENDING", attempts: sql`${outreachMessages.attempts} + 1` as any });
  try {
    const body = withOptOutLine(msg.body);
    const { providerMessageId } = await provider.sendText(accountId, msg.recipient, body);
    await redis.multi().incr(dailyKey(accountId)).expire(dailyKey(accountId), 172_800).exec();
    await recordSendResult(accountId, true);
    // SENT = accepted by WhatsApp. DELIVERED/READ only come from receipts/webhooks.
    await finish(msg.id, { status: "SENT", providerMessageId, sentAt: new Date(), error: null });
    await event(msg.id, "SENT", { provider: provider.kind });
    log.info({ messageId: msg.id, accountId }, "WhatsApp message sent");
    return "sent";
  } catch (err) {
    const e = err as Error;
    // A disconnected account is not a failed message; anything else counts towards the circuit breaker.
    if (!(err instanceof NotConnectedError)) await recordSendResult(accountId, false, e.message);
    if (err instanceof PermanentSendError || opts.isFinalAttempt) {
      await finish(msg.id, { status: "FAILED", failedAt: new Date(), error: e.message.slice(0, 500) });
      await event(msg.id, "FAILED", { error: e.message.slice(0, 300), code: (err as PermanentSendError).code ?? null });
      return "failed";
    }
    // Retryable: back to QUEUED so the retry is allowed to send.
    await finish(msg.id, { status: "QUEUED", error: err instanceof NotConnectedError ? "Waiting for the WhatsApp account to connect" : e.message.slice(0, 500) });
    throw err;
  }
}
