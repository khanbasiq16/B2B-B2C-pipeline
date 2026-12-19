import nodemailer from "nodemailer";
import { env } from "../../lib/env";
import { logger } from "../../lib/logger";
import type { Transporter } from "nodemailer";
import type { EmailProvider, OutboundEmail, SendResult, VerifiableEmailProvider } from "./types";
import { emailErrorDetails } from "../errorDetails";

const log = logger.child({ module: "email:smtp" });
const SMTP_STATUS_CACHE_MS = 5 * 60 * 1000;

export interface SmtpStatus {
  configured: boolean;
  ok: boolean;
  provider: "smtp";
  hostConfigured: boolean;
  port: number;
  secure: boolean;
  authConfigured: boolean;
  fromConfigured: boolean;
  replyToConfigured: boolean;
  lastError?: string;
}

export class SmtpProvider implements VerifiableEmailProvider {
  name = "smtp";
  private transporter: Transporter;

  constructor() {
    const missing = getSmtpConfigErrors();
    if (missing.length > 0) throw new Error(`SMTP is not configured: ${missing.join(", ")}`);
    this.transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE,
      auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
    });
  }

  async verify(): Promise<void> {
    await this.transporter.verify();
  }

  async send(message: OutboundEmail): Promise<SendResult> {
    log.info({ tag: "[EMAIL]", to: message.to, host: env.SMTP_HOST, port: env.SMTP_PORT, secure: env.SMTP_SECURE }, "SMTP connecting...");
    log.info({ tag: "[EMAIL]", to: message.to, from: message.fromAddress }, "Sending...");
    const info = await this.transporter.sendMail({
      from: `${message.fromName} <${message.fromAddress}>`,
      to: message.to,
      replyTo: message.replyTo,
      subject: message.subject,
      text: message.text,
      html: message.html,
      headers: message.headers,
    });
    log.info(
      {
        tag: "[EMAIL]",
        to: message.to,
        messageId: info.messageId,
        accepted: info.accepted.map(String),
        rejected: info.rejected.map(String),
        response: info.response,
      },
      "Provider response"
    );
    const accepted = info.accepted.map(String);
    const rejected = info.rejected.map(String);
    if (rejected.includes(message.to) || accepted.length === 0) {
      const err = new Error(info.response || `SMTP did not accept recipient ${message.to}`) as Error & {
        code?: string;
        response?: string;
      };
      err.code = rejected.length > 0 ? "SMTP_RECIPIENT_REJECTED" : "SMTP_NOT_ACCEPTED";
      err.response = info.response;
      throw err;
    }
    return {
      providerMessageId: info.messageId,
      accepted,
      rejected,
      response: info.response,
    };
  }
}

export function getSmtpConfigErrors(): string[] {
  const errors: string[] = [];
  if (!env.SMTP_HOST) errors.push("SMTP_HOST is not set");
  if (!env.SMTP_USER) errors.push("SMTP_USER is not set");
  if (!env.SMTP_PASS) errors.push("SMTP_PASS is not set");
  if (!env.EMAIL_FROM_ADDRESS) errors.push("EMAIL_FROM_ADDRESS is not set");
  return errors;
}

let cachedSmtpStatus: { status: SmtpStatus; checkedAt: number } | null = null;

export async function getSmtpStatus(force = false): Promise<SmtpStatus> {
  if (!force && cachedSmtpStatus && Date.now() - cachedSmtpStatus.checkedAt < SMTP_STATUS_CACHE_MS) {
    return cachedSmtpStatus.status;
  }

  const errors = getSmtpConfigErrors();
  const base = {
    configured: errors.length === 0,
    ok: false,
    provider: "smtp" as const,
    hostConfigured: Boolean(env.SMTP_HOST),
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    authConfigured: Boolean(env.SMTP_USER && env.SMTP_PASS),
    fromConfigured: Boolean(env.EMAIL_FROM_ADDRESS),
    replyToConfigured: Boolean(env.EMAIL_REPLY_TO),
  };

  if (errors.length > 0) {
    const status = { ...base, lastError: errors.join(", ") };
    cachedSmtpStatus = { status, checkedAt: Date.now() };
    return status;
  }

  try {
    await getSmtpProvider().verify();
    const status = { ...base, ok: true };
    cachedSmtpStatus = { status, checkedAt: Date.now() };
    return status;
  } catch (err) {
    const status = { ...base, lastError: formatSmtpError(err) };
    cachedSmtpStatus = { status, checkedAt: Date.now() };
    return status;
  }
}

let cachedSmtpProvider: SmtpProvider | null = null;

export function getSmtpProvider(): SmtpProvider {
  if (!cachedSmtpProvider) cachedSmtpProvider = new SmtpProvider();
  return cachedSmtpProvider;
}

export function formatSmtpError(err: unknown): string {
  return emailErrorDetails(err).message;
}
