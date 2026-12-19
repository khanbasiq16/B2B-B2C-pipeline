import { env } from "../lib/env";
import type { EmailProvider } from "./providers/types";
import { getSmtpProvider } from "./providers/smtp";

let cached: EmailProvider | null = null;

export function getConfiguredProvider(): EmailProvider {
  if (cached) return cached;
  if (env.EMAIL_PROVIDER !== "smtp") {
    throw new Error(`Unsupported EMAIL_PROVIDER "${env.EMAIL_PROVIDER}". Set EMAIL_PROVIDER=smtp.`);
  }
  cached = getSmtpProvider();
  return cached;
}
