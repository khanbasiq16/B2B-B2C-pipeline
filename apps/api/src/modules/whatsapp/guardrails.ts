import { and, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { parsePhoneNumberFromString } from "libphonenumber-js";
import { db } from "../../db/client";
import { messageDeliveryEvents, outreachMessages, whatsappAccounts } from "../../db/schema";
import { env } from "../../lib/env";
import { logger } from "../../lib/logger";
import { redis } from "../../lib/redis";
import { WHATSAPP_OPT_OUT_LINE } from "../outreach/pitch";

const log = logger.child({ module: "whatsapp:guardrails" });

/**
 * Sending guardrails for WhatsApp, Baileys especially.
 *
 * They lower the chance that a linked number is restricted by doing what
 * WhatsApp asks of senders: message only people who opted in, send few
 * messages, never repeat yourself to someone who did not answer, respect local
 * hours, make opting out easy, and stop early when recipients object (opt-outs)
 * or WhatsApp starts refusing messages. They deliberately contain NO evasion
 * techniques (no random "human" delays, typing simulation, number rotation or
 * message spinning): those break WhatsApp's terms. Nothing here can guarantee
 * a number is never restricted; the official WhatsApp Business Cloud API is the
 * supported way to send at volume.
 */

// ---------------------------------------------------------------- warm-up

/** Daily cap for a newly linked number: small at first, the configured maximum after two weeks. */
export const WARMUP_STAGES = [
  { untilDay: 3, cap: 10 },
  { untilDay: 7, cap: 25 },
  { untilDay: 14, cap: 50 },
];

export function warmupCap(linkedAt: Date | null, now = new Date(), max = env.WHATSAPP_MAX_PER_DAY, enabled = env.WHATSAPP_WARMUP) {
  if (!enabled || !linkedAt) return { cap: max, day: null as number | null, stage: "full" as const };
  const day = Math.floor((now.getTime() - linkedAt.getTime()) / 86_400_000);
  const stage = WARMUP_STAGES.find((s) => day < s.untilDay);
  return stage ? { cap: Math.min(stage.cap, max), day, stage: "warmup" as const } : { cap: max, day, stage: "full" as const };
}

/** When this phone number was first linked here (warm-up is per number, so re-linking a new number starts over). */
export async function linkedSince(account: { id: string; phoneNumber: string | null; createdAt: Date }): Promise<Date> {
  if (!account.phoneNumber) return account.createdAt;
  const key = `wa-firstlinked:${account.phoneNumber}`;
  await redis.set(key, new Date().toISOString(), "NX");
  const v = await redis.get(key);
  return v ? new Date(v) : account.createdAt;
}

export const dailyKey = (accountId: string, d = new Date()) => `wa-daily:${accountId}:${d.toISOString().slice(0, 10)}`;

// ---------------------------------------------------------------- local hours

/** A representative time zone per country (largest population centre for multi-zone countries). */
const COUNTRY_TZ: Record<string, string> = {
  US: "America/Chicago", CA: "America/Toronto", MX: "America/Mexico_City", BR: "America/Sao_Paulo", AR: "America/Argentina/Buenos_Aires",
  CO: "America/Bogota", CL: "America/Santiago", PE: "America/Lima", GB: "Europe/London", IE: "Europe/Dublin", DE: "Europe/Berlin",
  FR: "Europe/Paris", ES: "Europe/Madrid", IT: "Europe/Rome", NL: "Europe/Amsterdam", BE: "Europe/Brussels", CH: "Europe/Zurich",
  AT: "Europe/Vienna", SE: "Europe/Stockholm", NO: "Europe/Oslo", DK: "Europe/Copenhagen", FI: "Europe/Helsinki", PL: "Europe/Warsaw",
  PT: "Europe/Lisbon", GR: "Europe/Athens", TR: "Europe/Istanbul", RU: "Europe/Moscow", UA: "Europe/Kyiv", PK: "Asia/Karachi",
  IN: "Asia/Kolkata", BD: "Asia/Dhaka", LK: "Asia/Colombo", AE: "Asia/Dubai", SA: "Asia/Riyadh", QA: "Asia/Qatar", KW: "Asia/Kuwait",
  BH: "Asia/Bahrain", OM: "Asia/Muscat", EG: "Africa/Cairo", NG: "Africa/Lagos", KE: "Africa/Nairobi", ZA: "Africa/Johannesburg",
  MA: "Africa/Casablanca", SG: "Asia/Singapore", MY: "Asia/Kuala_Lumpur", ID: "Asia/Jakarta", PH: "Asia/Manila", TH: "Asia/Bangkok",
  VN: "Asia/Ho_Chi_Minh", CN: "Asia/Shanghai", HK: "Asia/Hong_Kong", JP: "Asia/Tokyo", KR: "Asia/Seoul", AU: "Australia/Sydney",
  NZ: "Pacific/Auckland",
};

export function timeZoneFor(e164: string): string {
  const country = parsePhoneNumberFromString(e164)?.country;
  return (country && COUNTRY_TZ[country]) || env.WHATSAPP_SEND_TIMEZONE || "UTC";
}

function parseWindow(window: string): { from: number; to: number } | null {
  const m = window.trim().match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  return { from: Number(m[1]) * 60 + Number(m[2]), to: Number(m[3]) * 60 + Number(m[4]) };
}

function minutesIn(tz: string, at: Date): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

/** 0 when a message may go out now; otherwise ms until the recipient's local sending window opens. */
export function msUntilSendWindow(e164: string, now = new Date(), window = env.WHATSAPP_SEND_WINDOW): number {
  const w = parseWindow(window);
  if (!w) return 0;
  const tz = timeZoneFor(e164);
  const inside = (t: Date) => {
    const m = minutesIn(tz, t);
    return w.from <= w.to ? m >= w.from && m < w.to : m >= w.from || m < w.to;
  };
  if (inside(now)) return 0;
  // Step in 5-minute increments (DST-safe) to the opening; at most a day ahead.
  for (let step = 5; step <= 24 * 60; step += 5) {
    const t = new Date(now.getTime() + step * 60_000);
    if (inside(t)) return step * 60_000;
  }
  return 0;
}

// ---------------------------------------------------------------- content

const SHORTENERS = /\b(bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd|buff\.ly|cutt\.ly|rebrand\.ly|shorturl\.at|rb\.gy|tiny\.cc)\//i;

/** Content that commonly gets messages reported: link shorteners, many links, shouting. */
export function contentProblems(body: string): string[] {
  const out: string[] = [];
  if (SHORTENERS.test(body)) out.push("uses a link shortener (they hide the destination and are often reported as spam)");
  const links = body.match(/\bhttps?:\/\/\S+|\bwww\.\S+/gi) ?? [];
  if (links.length > 2) out.push(`contains ${links.length} links (keep it to 2 or fewer)`);
  const letters = body.replace(/[^A-Za-z]/g, "");
  if (letters.length >= 40 && letters.replace(/[^A-Z]/g, "").length / letters.length > 0.6) out.push("is mostly CAPITAL LETTERS");
  if (body.length > 1500) out.push(`is ${body.length} characters long (keep a first message short)`);
  return out;
}

/** Every message says how to stop receiving them. */
export function withOptOutLine(body: string): string {
  return /\bstop\b/i.test(body) ? body : `${body.trimEnd()}\n\n${WHATSAPP_OPT_OUT_LINE}`;
}

// ---------------------------------------------------------------- repeats

/** A number that got a message in the cooldown window and has not replied is not messaged again. */
export async function recentUnansweredMessage(recipient: string, excludeMessageId: string, days = env.WHATSAPP_RECIPIENT_COOLDOWN_DAYS) {
  if (days <= 0) return null;
  const since = new Date(Date.now() - days * 86_400_000);
  const [prev] = await db
    .select({ id: outreachMessages.id, sentAt: outreachMessages.sentAt })
    .from(outreachMessages)
    .where(
      and(
        eq(outreachMessages.channel, "WHATSAPP"),
        eq(outreachMessages.recipient, recipient),
        ne(outreachMessages.id, excludeMessageId),
        inArray(outreachMessages.status, ["SENT", "DELIVERED", "READ"]),
        gte(outreachMessages.sentAt, since)
      )
    )
    .orderBy(sql`${outreachMessages.sentAt} desc`)
    .limit(1);
  if (!prev) return null;
  const [reply] = await db
    .select({ id: messageDeliveryEvents.id })
    .from(messageDeliveryEvents)
    .where(and(eq(messageDeliveryEvents.messageId, prev.id), eq(messageDeliveryEvents.status, "REPLIED")))
    .limit(1);
  return reply ? null : prev;
}

// ---------------------------------------------------------------- circuit breaker

const failKey = (accountId: string) => `wa-failstreak:${accountId}`;

export async function pauseSending(accountId: string, reason: string) {
  const [row] = await db.select({ pausedAt: whatsappAccounts.sendingPausedAt }).from(whatsappAccounts).where(eq(whatsappAccounts.id, accountId));
  if (!row || row.pausedAt) return;
  await db.update(whatsappAccounts).set({ sendingPausedAt: new Date(), sendingPausedReason: reason.slice(0, 500), updatedAt: new Date() }).where(eq(whatsappAccounts.id, accountId));
  log.warn({ accountId, reason }, "WhatsApp sending paused by guardrail");
}

export async function resumeSending(accountId: string) {
  await db.update(whatsappAccounts).set({ sendingPausedAt: null, sendingPausedReason: null, updatedAt: new Date() }).where(eq(whatsappAccounts.id, accountId));
  await redis.del(failKey(accountId));
}

export async function recordSendResult(accountId: string, ok: boolean, error?: string) {
  if (ok) {
    await redis.del(failKey(accountId));
    return;
  }
  const n = await redis.incr(failKey(accountId));
  await redis.expire(failKey(accountId), 86_400);
  if (n >= env.WHATSAPP_MAX_CONSECUTIVE_FAILURES) {
    await pauseSending(accountId, `${n} messages in a row failed (last error: ${(error ?? "unknown").slice(0, 200)}). Check the account before resuming.`);
  }
}

/** Opt-outs and sends in the last 24 h for an account. */
export async function optOutStats(accountId: string) {
  const since = new Date(Date.now() - 86_400_000);
  const [sent] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(outreachMessages)
    .where(and(eq(outreachMessages.whatsappAccountId, accountId), inArray(outreachMessages.status, ["SENT", "DELIVERED", "READ", "OPTED_OUT"]), gte(outreachMessages.sentAt, since)));
  const [opted] = await db
    .select({ n: sql<number>`count(distinct ${messageDeliveryEvents.messageId})::int` })
    .from(messageDeliveryEvents)
    .innerJoin(outreachMessages, eq(outreachMessages.id, messageDeliveryEvents.messageId))
    .where(and(eq(outreachMessages.whatsappAccountId, accountId), eq(messageDeliveryEvents.status, "OPTED_OUT"), gte(messageDeliveryEvents.createdAt, since)));
  return { sent24h: sent?.n ?? 0, optOuts24h: opted?.n ?? 0 };
}

/** Too many recipients saying STOP is the clearest sign messages are unwanted: stop before WhatsApp acts. */
export async function checkOptOutRate(accountId: string) {
  const { sent24h, optOuts24h } = await optOutStats(accountId);
  if (optOuts24h >= 3 && optOuts24h >= Math.max(1, sent24h) * env.WHATSAPP_MAX_OPTOUT_RATE) {
    await pauseSending(accountId, `${optOuts24h} recipients opted out in the last 24 h (of ${sent24h} messages sent). Review who you are messaging before resuming.`);
  }
}

/** Account-level view for the dashboard. */
export async function accountGuardrailStatus(account: typeof whatsappAccounts.$inferSelect) {
  const warm = warmupCap(await linkedSince(account));
  const sentToday = Number((await redis.get(dailyKey(account.id))) ?? 0);
  const failStreak = Number((await redis.get(failKey(account.id))) ?? 0);
  const stats = await optOutStats(account.id);
  return {
    dailyCap: warm.cap,
    warmupDay: warm.stage === "warmup" ? warm.day : null,
    sentToday,
    failStreak,
    ...stats,
    pausedAt: account.sendingPausedAt,
    pausedReason: account.sendingPausedReason,
  };
}

export function guardrailSettings() {
  return {
    perMinute: env.WHATSAPP_SEND_PER_MINUTE,
    maxPerDay: env.WHATSAPP_MAX_PER_DAY,
    warmup: env.WHATSAPP_WARMUP ? WARMUP_STAGES.map((s) => ({ ...s, cap: Math.min(s.cap, env.WHATSAPP_MAX_PER_DAY) })) : null,
    recipientCooldownDays: env.WHATSAPP_RECIPIENT_COOLDOWN_DAYS,
    sendWindow: parseWindow(env.WHATSAPP_SEND_WINDOW) ? env.WHATSAPP_SEND_WINDOW : null,
    fallbackTimeZone: env.WHATSAPP_SEND_TIMEZONE,
    maxConsecutiveFailures: env.WHATSAPP_MAX_CONSECUTIVE_FAILURES,
    maxOptOutRate: env.WHATSAPP_MAX_OPTOUT_RATE,
  };
}
