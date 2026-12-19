import { env } from "../../lib/env";
import type { EmailProvider, OutboundEmail, SendResult } from "./types";

export class ResendProvider implements EmailProvider {
  name = "resend";

  async send(message: OutboundEmail): Promise<SendResult> {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.EMAIL_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: `${message.fromName} <${message.fromAddress}>`,
        to: [message.to],
        reply_to: message.replyTo,
        subject: message.subject,
        text: message.text,
        html: message.html,
      }),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Resend send failed (${res.status}): ${body}`);
    }

    const data = (await res.json()) as { id?: string };
    return { providerMessageId: data.id ?? `resend-${Date.now()}` };
  }
}
