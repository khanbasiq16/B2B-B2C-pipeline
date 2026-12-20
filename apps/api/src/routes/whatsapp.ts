import express, { Router, type Request, type Response } from "express";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client";
import { whatsappAccounts } from "../db/schema";
import { env } from "../lib/env";
import { logger } from "../lib/logger";
import { redis } from "../lib/redis";
import { isEncryptionConfigured } from "../ai/crypto";
import { rateLimit } from "../middleware/rateLimit";
import { encryptCloudConfig, getAccount, publicAccount, qrKey, readCloudConfig, setAccountStatus } from "../modules/whatsapp/accounts";
import { clearAuthState, hasStoredSession } from "../modules/whatsapp/authStore";
import { mapCloudStatus, verifyWebhookSignature } from "../modules/whatsapp/cloudApi";
import { consentHistory, consentStates, recordConsent } from "../modules/whatsapp/consent";
import { publishControl } from "../modules/whatsapp/control";
import { guardrailSettings, resumeSending } from "../modules/whatsapp/guardrails";
import { toE164 } from "../modules/whatsapp/phone";
import { applyDeliveryStatus, handleInboundMessage } from "../modules/whatsapp/statusUpdates";

const log = logger.child({ module: "routes:whatsapp" });
const actor = (req: Request) => ((req as any).session?.user as string | undefined) ?? "api-token";
const writeLimiter = rateLimit({ redis, name: "wa-write", windowMs: 60_000, max: 30, key: actor });
const qrLimiter = rateLimit({ redis, name: "wa-qr", windowMs: 60_000, max: 90, key: actor });

function fail(res: Response, err: unknown) {
  const e = err as Error & { status?: number };
  if (e.status && e.status < 500) return res.status(e.status).json({ error: e.message });
  log.error({ err: e.message }, "whatsapp route failed");
  res.status(500).json({ error: "internal server error" });
}

export const whatsappRouter = Router();

whatsappRouter.get("/status", async (_req, res) => {
  res.json({
    enabled: env.WHATSAPP_ENABLED,
    baileysAllowed: env.WHATSAPP_ALLOW_BAILEYS,
    encryptionConfigured: isEncryptionConfigured(),
    sendPerMinute: env.WHATSAPP_SEND_PER_MINUTE,
    maxPerDay: env.WHATSAPP_MAX_PER_DAY,
    guardrails: guardrailSettings(),
  });
});

whatsappRouter.get("/accounts", async (_req, res) => {
  const rows = await db.select().from(whatsappAccounts).orderBy(desc(whatsappAccounts.createdAt));
  res.json({ accounts: await Promise.all(rows.map(publicAccount)) });
});

const cloudSchema = z.object({
  phoneNumberId: z.string().trim().min(3).max(64),
  accessToken: z.string().trim().min(10).max(1000),
  appSecret: z.string().trim().min(8).max(200),
  verifyToken: z.string().trim().min(8).max(200),
  templateName: z.string().trim().max(200).nullish(),
  templateLanguage: z.string().trim().max(20).nullish(),
});

const createSchema = z.discriminatedUnion("provider", [
  z.object({ provider: z.literal("BAILEYS"), label: z.string().trim().min(1).max(120) }),
  z.object({ provider: z.literal("CLOUD_API"), label: z.string().trim().min(1).max(120), phoneNumber: z.string().trim().max(30).nullish(), cloud: cloudSchema }),
]);

whatsappRouter.post("/accounts", writeLimiter, async (req, res) => {
  try {
    if (!env.WHATSAPP_ENABLED) return res.status(400).json({ error: "WhatsApp is disabled (WHATSAPP_ENABLED=false)" });
    if (!isEncryptionConfigured()) return res.status(400).json({ error: "Set AI_CONFIG_ENCRYPTION_KEY first: WhatsApp credentials are only stored encrypted" });
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
    const d = parsed.data;
    if (d.provider === "BAILEYS" && !env.WHATSAPP_ALLOW_BAILEYS) return res.status(400).json({ error: "Baileys accounts are disabled (WHATSAPP_ALLOW_BAILEYS=false)" });
    const [row] = await db
      .insert(whatsappAccounts)
      .values({
        label: d.label,
        provider: d.provider,
        phoneNumber: d.provider === "CLOUD_API" ? toE164(d.phoneNumber ?? null) : null,
        cloudConfigEnc: d.provider === "CLOUD_API" ? encryptCloudConfig(d.cloud) : null,
        status: d.provider === "CLOUD_API" ? "CONNECTED" : "DISCONNECTED",
        desiredState: d.provider === "CLOUD_API" ? "CONNECTED" : "DISCONNECTED",
        createdBy: actor(req),
      })
      .returning();
    if (d.provider === "CLOUD_API") await publishControl(row.id, "sync");
    log.info({ accountId: row.id, provider: row.provider, by: actor(req) }, "WhatsApp account created");
    res.status(201).json({ account: await publicAccount(row) });
  } catch (err) {
    fail(res, err);
  }
});

whatsappRouter.get("/accounts/:id", async (req, res) => {
  const a = await getAccount(req.params.id);
  if (!a) return res.status(404).json({ error: "account not found" });
  res.json({ account: await publicAccount(a), hasStoredSession: a.provider === "BAILEYS" ? await hasStoredSession(a.id) : null });
});

/** The current QR code (data URL, 60 s). Only for signed-in admins; never logged. */
whatsappRouter.get("/accounts/:id/qr", qrLimiter, async (req, res) => {
  const a = await getAccount(req.params.id);
  if (!a) return res.status(404).json({ error: "account not found" });
  const qr = a.provider === "BAILEYS" ? await redis.get(qrKey(a.id)) : null;
  res.setHeader("Cache-Control", "no-store");
  res.json({ status: a.status, qr, expiresInSeconds: qr ? await redis.ttl(qrKey(a.id)) : null });
});

whatsappRouter.post("/accounts/:id/connect", writeLimiter, async (req, res) => {
  const a = await getAccount(req.params.id);
  if (!a) return res.status(404).json({ error: "account not found" });
  if (a.provider === "BAILEYS" && !env.WHATSAPP_ALLOW_BAILEYS) return res.status(400).json({ error: "Baileys accounts are disabled" });
  if (a.provider === "CLOUD_API" && !readCloudConfig(a)) return res.status(400).json({ error: "Cloud API credentials are missing" });
  await setAccountStatus(a.id, a.provider === "CLOUD_API" ? "CONNECTED" : "CONNECTING", { desiredState: "CONNECTED", lastError: null });
  await publishControl(a.id, "connect");
  log.info({ accountId: a.id, by: actor(req) }, "WhatsApp connect requested");
  // A worker picks this up and opens the session; the status changes once WhatsApp confirms.
  res.status(202).json({ account: await publicAccount((await getAccount(a.id))!) });
});

whatsappRouter.post("/accounts/:id/reconnect", writeLimiter, async (req, res) => {
  const a = await getAccount(req.params.id);
  if (!a) return res.status(404).json({ error: "account not found" });
  await publishControl(a.id, "disconnect");
  await setAccountStatus(a.id, "RECONNECTING", { desiredState: "CONNECTED", lastError: null });
  setTimeout(() => void publishControl(a.id, "connect"), 1500);
  res.status(202).json({ account: await publicAccount((await getAccount(a.id))!) });
});

/** Clears a guardrail pause (circuit breaker) after an admin has checked the account. */
whatsappRouter.post("/accounts/:id/resume-sending", writeLimiter, async (req, res) => {
  const a = await getAccount(req.params.id);
  if (!a) return res.status(404).json({ error: "account not found" });
  await resumeSending(a.id);
  log.info({ accountId: a.id, by: (req as any).user ?? "admin" }, "WhatsApp sending resumed after guardrail pause");
  res.json({ account: await publicAccount((await getAccount(a.id))!) });
});

whatsappRouter.post("/accounts/:id/disconnect", writeLimiter, async (req, res) => {
  const a = await getAccount(req.params.id);
  if (!a) return res.status(404).json({ error: "account not found" });
  await setAccountStatus(a.id, "DISCONNECTED", { desiredState: "DISCONNECTED", lastDisconnectedAt: new Date() });
  await publishControl(a.id, "disconnect");
  res.json({ account: await publicAccount((await getAccount(a.id))!) });
});

/** Logs the linked device out (when connected) and deletes every stored session key. */
whatsappRouter.post("/accounts/:id/remove-session", writeLimiter, async (req, res) => {
  const a = await getAccount(req.params.id);
  if (!a) return res.status(404).json({ error: "account not found" });
  await setAccountStatus(a.id, "LOGGED_OUT", { desiredState: "DISCONNECTED", phoneNumber: null, lastDisconnectedAt: new Date() });
  await publishControl(a.id, "logout");
  // Give the worker holding the socket a moment to log out, then clear the keys regardless.
  setTimeout(() => void clearAuthState(a.id).catch(() => undefined), 3000);
  log.info({ accountId: a.id, by: actor(req) }, "WhatsApp session removal requested");
  res.json({ account: await publicAccount((await getAccount(a.id))!) });
});

whatsappRouter.patch("/accounts/:id", writeLimiter, async (req, res) => {
  const a = await getAccount(req.params.id);
  if (!a) return res.status(404).json({ error: "account not found" });
  const parsed = z.object({ label: z.string().trim().min(1).max(120).optional(), cloud: cloudSchema.partial().optional() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid input" });
  const update: Partial<typeof whatsappAccounts.$inferInsert> = { updatedAt: new Date() };
  if (parsed.data.label) update.label = parsed.data.label;
  if (parsed.data.cloud && a.provider === "CLOUD_API") {
    const merged = { ...(readCloudConfig(a) ?? {}), ...Object.fromEntries(Object.entries(parsed.data.cloud).filter(([, v]) => v !== undefined && v !== "")) };
    const check = cloudSchema.safeParse(merged);
    if (!check.success) return res.status(400).json({ error: "Cloud API config incomplete" });
    update.cloudConfigEnc = encryptCloudConfig(check.data);
  }
  const [row] = await db.update(whatsappAccounts).set(update).where(eq(whatsappAccounts.id, a.id)).returning();
  res.json({ account: await publicAccount(row) });
});

whatsappRouter.delete("/accounts/:id", writeLimiter, async (req, res) => {
  const a = await getAccount(req.params.id);
  if (!a) return res.status(404).json({ error: "account not found" });
  await publishControl(a.id, "logout");
  await new Promise((r) => setTimeout(r, 1000));
  await db.delete(whatsappAccounts).where(eq(whatsappAccounts.id, a.id)); // auth state cascades
  await publishControl(a.id, "sync");
  res.status(204).end();
});

// ---- consent ----

const consentSchema = z.object({
  phone: z.string().trim().min(5).max(30),
  status: z.enum(["OPTED_IN", "OPTED_OUT"]),
  source: z.string().trim().min(2).max(200),
  evidence: z.string().trim().max(2000).nullish(),
  defaultCountry: z.string().trim().length(2).nullish(),
});

whatsappRouter.post("/consent", writeLimiter, async (req, res) => {
  try {
    const parsed = consentSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
    const e164 = toE164(parsed.data.phone, parsed.data.defaultCountry ?? null);
    if (!e164) return res.status(400).json({ error: "not a valid phone number (use +country format)" });
    const record = await recordConsent({ channel: "WHATSAPP", address: e164, status: parsed.data.status, source: parsed.data.source, evidence: parsed.data.evidence, recordedBy: actor(req) });
    res.status(201).json({ record });
  } catch (err) {
    fail(res, err);
  }
});

whatsappRouter.get("/consent", async (req, res) => {
  const phones = String(req.query.phones ?? "")
    .split(",")
    .map((p) => toE164(p))
    .filter((p): p is string => Boolean(p))
    .slice(0, 200);
  const states = await consentStates("WHATSAPP", phones);
  res.json({ consent: Object.fromEntries(states) });
});

whatsappRouter.get("/consent/:phone/history", async (req, res) => {
  const e164 = toE164(req.params.phone);
  if (!e164) return res.status(400).json({ error: "invalid phone" });
  res.json({ history: await consentHistory("WHATSAPP", e164) });
});

// ---- Cloud API webhook (public, signature-verified) ----

export const whatsappWebhookRouter = Router();

/** Meta's subscription handshake: echo hub.challenge when the verify token matches an account. */
whatsappWebhookRouter.get("/", async (req, res) => {
  const mode = req.query["hub.mode"];
  const token = String(req.query["hub.verify_token"] ?? "");
  const challenge = String(req.query["hub.challenge"] ?? "");
  if (mode !== "subscribe" || !token) return res.sendStatus(403);
  const rows = await db.select().from(whatsappAccounts).where(eq(whatsappAccounts.provider, "CLOUD_API"));
  const match = rows.some((a) => readCloudConfig(a)?.verifyToken === token);
  if (!match) return res.sendStatus(403);
  res.type("text/plain").send(challenge);
});

whatsappWebhookRouter.post("/", express.raw({ type: "*/*", limit: "1mb" }), async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
  let payload: any;
  try {
    payload = JSON.parse(raw.toString("utf8"));
  } catch {
    return res.sendStatus(400);
  }
  const rows = await db.select().from(whatsappAccounts).where(eq(whatsappAccounts.provider, "CLOUD_API"));
  const signature = req.header("x-hub-signature-256");
  for (const entry of payload?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      const value = change?.value ?? {};
      const phoneNumberId = value?.metadata?.phone_number_id;
      const account = rows.find((a) => readCloudConfig(a)?.phoneNumberId === phoneNumberId);
      const cfg = account ? readCloudConfig(account) : null;
      // Every change must be signed with its account's app secret.
      if (!cfg || !verifyWebhookSignature(raw, signature, cfg.appSecret)) {
        log.warn({ phoneNumberId }, "webhook rejected: unknown account or bad signature");
        return res.sendStatus(401);
      }
      for (const s of value.statuses ?? []) {
        const mapped = mapCloudStatus(String(s?.status ?? ""));
        if (mapped && s?.id) await applyDeliveryStatus(String(s.id), mapped, { provider: "CLOUD_API", error: s?.errors?.[0]?.title ?? null, code: s?.errors?.[0]?.code ?? null });
      }
      for (const m of value.messages ?? []) {
        const from = toE164(`+${String(m?.from ?? "").replace(/[^\d]/g, "")}`);
        if (from) await handleInboundMessage(from, m?.text?.body ?? null, "WhatsApp reply (Cloud API)");
      }
    }
  }
  res.sendStatus(200);
});
