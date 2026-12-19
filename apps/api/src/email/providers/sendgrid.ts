import { env } from "../../lib/env";
import type { EmailProvider, OutboundEmail, SendResult } from "./types";

export class SendGridProvider implements EmailProvider {
  name = "sendgrid";

  async send(message: OutboundEmail): Promise<SendResult> {
    const res = await fetch("https://api.sendgrid.com/v3/mail/send", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.EMAIL_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: message.to }] }],
        from: { email: message.fromAddress, name: message.fromName },
        reply_to: message.replyTo ? { email: message.replyTo } : undefined,
        subject: message.subject,
        content: [
          { type: "text/plain", value: message.text },
          { type: "text/html", value: message.html },
        ],
      }),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`SendGrid send failed (${res.status}): ${body}`);
    }

    const providerMessageId = res.headers.get("x-message-id") ?? `sendgrid-${Date.now()}`;
    return { providerMessageId };
  }
}
