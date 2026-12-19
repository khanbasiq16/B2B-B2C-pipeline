import crypto from "node:crypto";

/**
 * AES-256-GCM at-rest encryption for provider API keys.
 *
 * The master key never leaves the server environment; only ciphertext is
 * written to Postgres, and plaintext exists solely inside a provider adapter
 * for the duration of one request. Nothing here is ever logged or returned to
 * the browser — see routes/ai.ts, which serves `apiKeyMasked` only.
 */

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12; // GCM standard
const KEY_BYTES = 32;

function loadMasterKey(): Buffer {
  const raw = process.env.AI_CONFIG_ENCRYPTION_KEY?.trim();
  if (!raw) {
    throw new Error(
      "AI_CONFIG_ENCRYPTION_KEY is not set — required to store or read AI provider API keys. " +
        "Generate one with: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\""
    );
  }

  const key = /^[0-9a-f]{64}$/i.test(raw)
    ? Buffer.from(raw, "hex")
    : Buffer.from(raw, "base64");

  if (key.length !== KEY_BYTES) {
    throw new Error(
      `AI_CONFIG_ENCRYPTION_KEY must decode to ${KEY_BYTES} bytes (got ${key.length}). ` +
        "Use 64 hex characters or a 32-byte base64 value."
    );
  }
  return key;
}

/** True when a usable master key is configured — lets routes fail loudly but early. */
export function isEncryptionConfigured(): boolean {
  try {
    loadMasterKey();
    return true;
  } catch {
    return false;
  }
}

/** Returns `iv:authTag:ciphertext`, all base64. */
export function encryptSecret(plaintext: string): string {
  const key = loadMasterKey();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return [iv.toString("base64"), authTag.toString("base64"), ciphertext.toString("base64")].join(":");
}

export function decryptSecret(payload: string): string {
  const key = loadMasterKey();
  const [ivB64, tagB64, dataB64] = payload.split(":");
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error("Stored API key is malformed (expected iv:authTag:ciphertext)");
  }
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

/** Last 4 characters, stored alongside the ciphertext purely for display. */
export function lastFourOf(apiKey: string): string {
  return apiKey.trim().slice(-4);
}

/** What the browser is allowed to see, e.g. `sk-••••••••7X9P`. */
export function maskKey(last4: string | null | undefined): string {
  return `${"•".repeat(20)}${last4 ?? "????"}`;
}
