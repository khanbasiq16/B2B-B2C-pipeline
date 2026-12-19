import { env } from "../../lib/env";
import type { EmailProvider, OutboundEmail, SendResult } from "./types";

export class MailgunProvider implements EmailProvider {
  name = "mailgun";

  async send(message: OutboundEmail): Promise<SendResult> {
    if (!env.MAILGUN_DOMAIN) throw new Error("MAILGUN_DOMAIN is not set");

    const form = new URLSearchParams();
    form.set("from", `${message.fromName} <${message.fromAddress}>`);
    form.set("to", message.to);
    form.set("subject", message.subject);
    form.set("text", message.text);
    form.set("html", message.html);
    if (message.replyTo) form.set("h:Reply-To", message.replyTo);

    const res = await fetch(`https://api.mailgun.net/v3/${env.MAILGUN_DOMAIN}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`api:${env.EMAIL_API_KEY}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Mailgun send failed (${res.status}): ${body}`);
    }

    const data = (await res.json()) as { id?: string };
    return { providerMessageId: data.id ?? `mailgun-${Date.now()}` };
  }
}
