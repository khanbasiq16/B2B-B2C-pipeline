import { eq } from "drizzle-orm";
import { db } from "../../db/client";
import { whatsappAccounts } from "../../db/schema";
import { decryptSecret, encryptSecret } from "../../ai/crypto";
import { redis } from "../../lib/redis";
import { accountGuardrailStatus } from "./guardrails";
import type { WhatsAppAccountStatus } from "./types";

export type WhatsAppAccount = typeof whatsappAccounts.$inferSelect;

export interface CloudApiConfig {
  phoneNumberId: string;
  accessToken: string;
  /** App secret, used to verify webhook signatures. */
  appSecret: string;
  verifyToken: string;
  /** Approved message template for business-initiated messages (body variable {{1}} receives the message). */
  templateName?: string | null;
  templateLanguage?: string | null;
}

export const qrKey = (accountId: string) => `wa:qr:${accountId}`;
export const lockKey = (accountId: string) => `wa:lock:${accountId}`;
export const QR_TTL_SECONDS = 60;

export async function getAccount(id: string) {
  const [a] = await db.select().from(whatsappAccounts).where(eq(whatsappAccounts.id, id));
  return a ?? null;
}

export async function setAccountStatus(
  id: string,
  status: WhatsAppAccountStatus,
  extra: Partial<Pick<WhatsAppAccount, "phoneNumber" | "lastError" | "lastConnectedAt" | "lastDisconnectedAt" | "desiredState">> = {}
) {
  await db.update(whatsappAccounts).set({ status, ...extra, updatedAt: new Date() }).where(eq(whatsappAccounts.id, id));
}

export function encryptCloudConfig(cfg: CloudApiConfig) {
  return encryptSecret(JSON.stringify(cfg));
}

export function readCloudConfig(a: Pick<WhatsAppAccount, "cloudConfigEnc">): CloudApiConfig | null {
  if (!a.cloudConfigEnc) return null;
  try {
    return JSON.parse(decryptSecret(a.cloudConfigEnc)) as CloudApiConfig;
  } catch {
    return null;
  }
}

/** The only shape that leaves the API: no session keys, no tokens. */
export async function publicAccount(a: WhatsAppAccount) {
  const cfg = a.provider === "CLOUD_API" ? readCloudConfig(a) : null;
  const holder = await redis.get(lockKey(a.id)).catch(() => null);
  return {
    id: a.id,
    label: a.label,
    provider: a.provider,
    phoneNumber: a.phoneNumber,
    status: a.status,
    desiredState: a.desiredState,
    lastConnectedAt: a.lastConnectedAt,
    lastDisconnectedAt: a.lastDisconnectedAt,
    lastError: a.lastError,
    guardrails: await accountGuardrailStatus(a).catch(() => null),
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    /** A worker currently holds this account's session (heartbeat lock present). */
    sessionHealthy: a.provider === "CLOUD_API" ? Boolean(cfg) : Boolean(holder) && a.status === "CONNECTED",
    cloud: cfg
      ? { phoneNumberId: cfg.phoneNumberId, templateName: cfg.templateName ?? null, templateLanguage: cfg.templateLanguage ?? null, tokenSet: Boolean(cfg.accessToken) }
      : null,
  };
}
