import crypto from "node:crypto";
import { env } from "../../lib/env";
import { getAccount, readCloudConfig } from "./accounts";
import { NotConnectedError, PermanentSendError, type WhatsAppProvider } from "./types";

type FetchLike = typeof fetch;
let fetchImpl: FetchLike = (...args) => fetch(...args);
export function setCloudFetchForTests(f: FetchLike | null) {
  fetchImpl = f ?? ((...args) => fetch(...args));
}

/** Graph API error codes that retrying will not fix. */
const PERMANENT_CODES = new Set([131026, 131047, 131051, 132000, 132001, 132005, 132007, 132012, 133010, 100, 190]);

/**
 * WhatsApp Business Cloud API (official). Business-initiated conversations
 * need an approved template; free-form text only works inside the 24-hour
 * customer-service window, and Meta rejects it otherwise (error 131047).
 */
export const cloudApiProvider: WhatsAppProvider = {
  kind: "CLOUD_API",
  async sendText(accountId, toE164, text) {
    const account = await getAccount(accountId);
    const cfg = account ? readCloudConfig(account) : null;
    if (!cfg?.accessToken || !cfg.phoneNumberId) throw new NotConnectedError("Cloud API account is not configured");
    const to = toE164.replace(/[^\d]/g, "");
    const body = cfg.templateName
      ? {
          messaging_product: "whatsapp",
          to,
          type: "template",
          template: {
            name: cfg.templateName,
            language: { code: cfg.templateLanguage || "en" },
            components: [{ type: "body", parameters: [{ type: "text", text }] }],
          },
        }
      : { messaging_product: "whatsapp", to, type: "text", text: { body: text, preview_url: false } };
    const url = `${env.WHATSAPP_CLOUD_API_BASE}/${env.WHATSAPP_CLOUD_API_VERSION}/${encodeURIComponent(cfg.phoneNumberId)}/messages`;
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { code?: number; message?: string } };
    if (!res.ok || !json.messages?.[0]?.id) {
      const code = json.error?.code;
      const message = `Cloud API ${res.status}${code ? ` (code ${code})` : ""}: ${json.error?.message ?? "no message id returned"}`;
      if (res.status === 401 || res.status === 403 || (code && PERMANENT_CODES.has(code)) || (res.status >= 400 && res.status < 500 && res.status !== 429)) {
        throw new PermanentSendError(message, code ? String(code) : undefined);
      }
      throw new Error(message);
    }
    return { providerMessageId: json.messages[0].id };
  },
};

/** X-Hub-Signature-256: "sha256=" + HMAC-SHA256(rawBody, appSecret). */
export function verifyWebhookSignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header?.startsWith("sha256=") || !appSecret) return false;
  const expected = crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const given = header.slice("sha256=".length);
  if (given.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given, "hex"), Buffer.from(expected, "hex"));
}

/** Meta status names → our message statuses. */
export function mapCloudStatus(s: string): "SENT" | "DELIVERED" | "READ" | "FAILED" | null {
  switch (s) {
    case "sent":
      return "SENT";
    case "delivered":
      return "DELIVERED";
    case "read":
      return "READ";
    case "failed":
      return "FAILED";
    default:
      return null;
  }
}
