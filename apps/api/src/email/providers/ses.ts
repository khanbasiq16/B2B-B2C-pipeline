import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { env } from "../../lib/env";
import type { EmailProvider, OutboundEmail, SendResult } from "./types";

export class SesProvider implements EmailProvider {
  name = "ses";
  private client: SESv2Client;

  constructor() {
    this.client = new SESv2Client({ region: env.SES_REGION });
  }

  async send(message: OutboundEmail): Promise<SendResult> {
    const command = new SendEmailCommand({
      FromEmailAddress: `${message.fromName} <${message.fromAddress}>`,
      Destination: { ToAddresses: [message.to] },
      ReplyToAddresses: message.replyTo ? [message.replyTo] : undefined,
      Content: {
        Simple: {
          Subject: { Data: message.subject },
          Body: {
            Text: { Data: message.text },
            Html: { Data: message.html },
          },
        },
      },
    });
    const result = await this.client.send(command);
    return { providerMessageId: result.MessageId ?? `ses-${Date.now()}` };
  }
}
