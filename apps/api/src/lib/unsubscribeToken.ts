import crypto from "node:crypto";
import { env } from "./env";

// Signed (not just base64) so the public unsubscribe endpoint can't be used
// to enumerate/flip arbitrary lead ids — only a token we actually issued
// for that lead will verify.
export function makeUnsubscribeToken(leadId: string): string {
  const sig = crypto
    .createHmac("sha256", env.SESSION_SECRET)
    .update(leadId)
    .digest("hex")
    .slice(0, 24);
  return Buffer.from(`${leadId}.${sig}`).toString("base64url");
}

export function verifyUnsubscribeToken(token: string): string | null {
  try {
    const decoded = Buffer.from(token, "base64url").toString("utf8");
    const [leadId, sig] = decoded.split(".");
    if (!leadId || !sig) return null;
    const expected = crypto
      .createHmac("sha256", env.SESSION_SECRET)
      .update(leadId)
      .digest("hex")
      .slice(0, 24);
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    return leadId;
  } catch {
    return null;
  }
}
