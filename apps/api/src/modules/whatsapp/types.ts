export type WhatsAppProviderKind = "BAILEYS" | "CLOUD_API";
export type WhatsAppAccountStatus = "DISCONNECTED" | "CONNECTING" | "QR_READY" | "CONNECTED" | "RECONNECTING" | "LOGGED_OUT" | "ERROR";

export interface WhatsAppSendResult {
  /** WhatsApp's id for the message; delivery/read updates refer to it. */
  providerMessageId: string;
}

/** What every WhatsApp provider offers the send worker. */
export interface WhatsAppProvider {
  readonly kind: WhatsAppProviderKind;
  sendText(accountId: string, toE164: string, text: string): Promise<WhatsAppSendResult>;
}

/** Retrying cannot help (number not on WhatsApp, template rejected, outside the messaging window…). */
export class PermanentSendError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
    this.name = "PermanentSendError";
  }
}

/** The account isn't connected right now; the job waits and retries. */
export class NotConnectedError extends Error {
  constructor(message = "WhatsApp account is not connected") {
    super(message);
    this.name = "NotConnectedError";
  }
}

/** Message statuses, in order; a status update never moves a message backwards. */
export const DELIVERY_ORDER = ["QUEUED", "SENDING", "SENT", "DELIVERED", "READ"] as const;
