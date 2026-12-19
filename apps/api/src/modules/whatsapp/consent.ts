import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "../../db/client";
import { contactConsentRecords, outreachMessages } from "../../db/schema";

export type ConsentChannel = "WHATSAPP" | "EMAIL";
export type ConsentStatus = "OPTED_IN" | "OPTED_OUT";
export type ConsentState = ConsentStatus | "UNKNOWN";

/** Inbound replies that withdraw consent. Matched on the whole trimmed message, case-insensitively. */
export const OPT_OUT_WORDS = ["stop", "unsubscribe", "opt out", "opt-out", "optout", "remove me", "cancel", "end", "quit"];

export function isOptOutText(text: string | null | undefined): boolean {
  if (!text) return false;
  const t = text.trim().toLowerCase().replace(/[.!\s]+$/g, "");
  return OPT_OUT_WORDS.includes(t);
}

export function normalizeAddress(channel: ConsentChannel, address: string) {
  return channel === "EMAIL" ? address.trim().toLowerCase() : address.trim();
}

/** Latest consent state per address (the newest record wins). */
export async function consentStates(channel: ConsentChannel, addresses: string[]): Promise<Map<string, ConsentState>> {
  const out = new Map<string, ConsentState>();
  const list = [...new Set(addresses.filter(Boolean).map((a) => normalizeAddress(channel, a)))];
  for (const a of list) out.set(a, "UNKNOWN");
  if (!list.length) return out;
  const rows = await db
    .selectDistinctOn([contactConsentRecords.address], { address: contactConsentRecords.address, status: contactConsentRecords.status })
    .from(contactConsentRecords)
    .where(and(eq(contactConsentRecords.channel, channel), inArray(contactConsentRecords.address, list)))
    .orderBy(contactConsentRecords.address, desc(contactConsentRecords.createdAt), desc(sql`ctid`));
  for (const r of rows) out.set(r.address, r.status as ConsentStatus);
  return out;
}

export async function consentState(channel: ConsentChannel, address: string): Promise<ConsentState> {
  return (await consentStates(channel, [address])).get(normalizeAddress(channel, address)) ?? "UNKNOWN";
}

/**
 * Records consent or an opt-out. Opting in needs a source and evidence (how
 * the person agreed); an opt-out also cancels that address's unsent messages.
 */
export async function recordConsent(input: {
  channel: ConsentChannel;
  address: string;
  status: ConsentStatus;
  source: string;
  evidence?: string | null;
  recordedBy?: string | null;
}) {
  const address = normalizeAddress(input.channel, input.address);
  if (input.status === "OPTED_IN" && !input.evidence?.trim()) {
    throw Object.assign(new Error("opt-in needs evidence (how and when the contact agreed to be messaged)"), { status: 400 });
  }
  const [row] = await db
    .insert(contactConsentRecords)
    .values({ channel: input.channel, address, status: input.status, source: input.source, evidence: input.evidence ?? null, recordedBy: input.recordedBy ?? null })
    .returning();
  if (input.status === "OPTED_OUT" && input.channel === "WHATSAPP") {
    await db
      .update(outreachMessages)
      .set({ status: "OPTED_OUT", error: "recipient opted out", updatedAt: new Date() })
      .where(and(eq(outreachMessages.channel, "WHATSAPP"), eq(outreachMessages.recipient, address), inArray(outreachMessages.status, ["GENERATED", "APPROVED", "QUEUED"])));
  }
  return row;
}

export async function consentHistory(channel: ConsentChannel, address: string) {
  return db
    .select()
    .from(contactConsentRecords)
    .where(and(eq(contactConsentRecords.channel, channel), eq(contactConsentRecords.address, normalizeAddress(channel, address))))
    .orderBy(desc(contactConsentRecords.createdAt));
}
