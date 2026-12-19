import crypto from "crypto";
import { env } from "../lib/env";

const ALGORITHM = "aes-256-gcm";
const PREFIX = "v1";

function key(): Buffer {
  if (!env.SCRAPER_CONFIG_ENCRYPTION_KEY) {
    throw new Error("SCRAPER_CONFIG_ENCRYPTION_KEY is required to save encrypted scraper tokens");
  }
  return crypto.createHash("sha256").update(env.SCRAPER_CONFIG_ENCRYPTION_KEY).digest();
}

export function encryptSecret(value: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [PREFIX, iv.toString("base64"), tag.toString("base64"), encrypted.toString("base64")].join(":");
}

export function decryptSecret(value: string): string {
  const [version, iv, tag, encrypted] = value.split(":");
  if (version !== PREFIX || !iv || !tag || !encrypted) {
    throw new Error("Invalid encrypted scraper token format");
  }
  const decipher = crypto.createDecipheriv(ALGORITHM, key(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(encrypted, "base64")), decipher.final()]).toString("utf8");
}

export function maskSecret(value: string | null | undefined): string {
  if (!value) return "";
  if (value.length <= 8) return "********";
  return `${value.slice(0, 4)}${"*".repeat(12)}${value.slice(-4)}`;
}
