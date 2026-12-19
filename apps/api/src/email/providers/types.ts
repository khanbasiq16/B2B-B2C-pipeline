export interface OutboundEmail {
  to: string;
  fromName: string;
  fromAddress: string;
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
  headers?: Record<string, string>;
}

export interface SendResult {
  providerMessageId: string;
  accepted?: string[];
  rejected?: string[];
  response?: string;
}

export interface EmailProvider {
  name: string;
  send(message: OutboundEmail): Promise<SendResult>;
}

export interface VerifiableEmailProvider extends EmailProvider {
  verify(): Promise<void>;
}
