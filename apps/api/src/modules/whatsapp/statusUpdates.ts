import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../db/client";
import { messageDeliveryEvents, outreachMessages } from "../../db/schema";
import { logger } from "../../lib/logger";
import { isOptOutText, recordConsent } from "./consent";
import { DELIVERY_ORDER } from "./types";

import { checkOptOutRate } from "./guardrails";

const log = logger.child({ module: "whatsapp:status" });

const rank = (s: string) => DELIVERY_ORDER.indexOf(s as (typeof DELIVERY_ORDER)[number]);

/**
 * Applies a delivery status reported by WhatsApp (Baileys receipt or Cloud API
 * webhook). Only these confirmations ever mark a message DELIVERED or READ.
 */
export async function applyDeliveryStatus(providerMessageId: string, status: "SENT" | "DELIVERED" | "READ" | "FAILED", detail: Record<string, unknown> = {}) {
  const [msg] = await db.select().from(outreachMessages).where(eq(outreachMessages.providerMessageId, providerMessageId));
  if (!msg) return null;
  await db.insert(messageDeliveryEvents).values({ messageId: msg.id, status, detail });
  const now = new Date();
  if (status === "FAILED") {
    if (rank(msg.status) >= rank("DELIVERED")) return msg; // a late failure can't undo a delivery receipt
    await db.update(outreachMessages).set({ status: "FAILED", failedAt: now, error: String(detail.error ?? "WhatsApp reported the message as failed"), updatedAt: now }).where(eq(outreachMessages.id, msg.id));
    return { ...msg, status: "FAILED" };
  }
  if (rank(status) <= rank(msg.status)) return msg;
  await db
    .update(outreachMessages)
    .set({
      status,
      ...(status === "SENT" ? { sentAt: msg.sentAt ?? now } : {}),
      ...(status === "DELIVERED" ? { deliveredAt: now } : {}),
      ...(status === "READ" ? { readAt: now, deliveredAt: msg.deliveredAt ?? now } : {}),
      updatedAt: now,
    })
    .where(eq(outreachMessages.id, msg.id));
  return { ...msg, status };
}

/**
 * An inbound WhatsApp message. Only opt-out keywords act on it ("STOP" etc.);
 * a reply is recorded as an event on the conversation's last message. The
 * message text itself is not stored.
 */
export async function handleInboundMessage(fromE164: string, text: string | null | undefined, source: string) {
  const recent = await db
    .select({ id: outreachMessages.id, accountId: outreachMessages.whatsappAccountId })
    .from(outreachMessages)
    .where(and(eq(outreachMessages.channel, "WHATSAPP"), eq(outreachMessages.recipient, fromE164), inArray(outreachMessages.status, ["SENT", "DELIVERED", "READ", "TEST_SENT"])))
    .limit(1);
  if (isOptOutText(text)) {
    await recordConsent({ channel: "WHATSAPP", address: fromE164, status: "OPTED_OUT", source, evidence: "inbound opt-out keyword", recordedBy: "system" });
    if (recent[0]) await db.insert(messageDeliveryEvents).values({ messageId: recent[0].id, status: "OPTED_OUT", detail: { source } });
    log.info({ source }, "WhatsApp opt-out recorded");
    // Circuit breaker: many opt-outs means the messages are unwanted — pause before WhatsApp restricts the number.
    if (recent[0]?.accountId) await checkOptOutRate(recent[0].accountId).catch((err) => log.warn({ err: (err as Error).message }, "opt-out rate check failed"));
    return "OPTED_OUT" as const;
  }
  if (recent[0]) await db.insert(messageDeliveryEvents).values({ messageId: recent[0].id, status: "REPLIED", detail: { source } });
  return recent[0] ? ("REPLIED" as const) : ("IGNORED" as const);
}
