import { eq, or, and, ne } from "drizzle-orm";
import { db } from "../db/client";
import { leads, campaigns, suppressionEntries, emailEvents } from "../db/schema";
import { env } from "../lib/env";
import { isTestMode } from "../lib/sendingMode";
import { logger } from "../lib/logger";
import { makeUnsubscribeToken } from "../lib/unsubscribeToken";
import { recordLeadEvent } from "../services/leadEvents";
import { syncCampaignRunStats } from "../services/campaignRuns";
import { renderComplianceFooterHtml, renderComplianceFooterText, textToEmailHtml } from "../services/emailRendering";
import { getEffectiveOutreachProfile } from "../services/outreachProfile";
import { getConfiguredProvider } from "./providerFactory";
import { emailErrorDetails } from "./errorDetails";
import type { OutboundEmail } from "./providers/types";

const log = logger.child({ module: "email:send" });

export type SendOutcome =
  | { status: "sent"; providerMessageId: string }
  | { status: "suppressed"; reason: string }
  | { status: "deferred"; reason: string; retryAfterMs: number }
  | { status: "failed"; error: string };

/**
 * Sends one lead's queued email through SMTP. Performs
 * every safety check from §7 before touching a provider: suppression list,
 * unsubscribe flag, block flag, and duplicate-send protection (never email
 * the same address/domain twice unless the lead was explicitly re-queued).
 */
/**
 * TEST_MODE: records exactly what would have been sent without contacting
 * any email provider. The lead is marked SENT with isTestSend = true and a
 * TEST_SEND event, so simulated sends stay distinguishable from real ones.
 */
async function simulateTestSend(
  lead: typeof leads.$inferSelect,
  campaign: typeof campaigns.$inferSelect,
  text: string
): Promise<SendOutcome> {
  const providerMessageId = `test-${lead.id}-${Date.now()}`;
  await db
    .update(leads)
    .set({
      emailStatus: "SENT",
      emailSentAt: new Date(),
      isTestSend: true,
      emailError: null,
      emailErrorCode: null,
      smtpResponse: null,
      emailFailedAt: null,
      lastError: null,
      failureStage: null,
      updatedAt: new Date(),
    })
    .where(eq(leads.id, lead.id));
  await db.insert(emailEvents).values({
    leadId: lead.id,
    type: "TEST_SEND",
    providerMessageId,
    payload: { to: lead.email, subject: lead.emailSubject, body: text, testMode: true },
  });
  await recordLeadEvent({
    campaignId: lead.campaignId,
    campaignRunId: lead.campaignRunId,
    leadId: lead.id,
    status: "Email Sent",
    message: `TEST_MODE: email to ${lead.email} simulated, not sent`,
    payload: { to: lead.email, subject: lead.emailSubject, testMode: true },
  });
  await db
    .update(campaigns)
    .set({ emailsSent: campaign.emailsSent + 1, updatedAt: new Date() })
    .where(eq(campaigns.id, campaign.id));
  await syncCampaignRunStats(lead.campaignRunId);
  log.info({ leadId: lead.id, to: lead.email }, "TEST_MODE send simulated");
  return { status: "sent", providerMessageId };
}

export async function sendLeadEmail(leadId: string): Promise<SendOutcome> {
  const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
  if (!lead) return { status: "failed", error: "lead not found" };
  if (!lead.email) {
    await markEmailFailed(leadId, "lead has no email address", "EMAIL_MISSING", null);
    return { status: "failed", error: "lead has no email address" };
  }
  if (!lead.emailSubject || !lead.emailBody) {
    await markEmailFailed(leadId, "email not generated yet", "EMAIL_NOT_GENERATED", null);
    return { status: "failed", error: "email not generated yet" };
  }

  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, lead.campaignId));
  if (!campaign) return { status: "failed", error: "campaign not found" };

  // --- Safety checks -------------------------------------------------
  if (lead.blocked) {
    await recordLeadEvent({
      campaignId: lead.campaignId,
      campaignRunId: lead.campaignRunId,
      leadId,
      status: "Skipped",
      message: `Skipped ${lead.companyName}: lead is blocked`,
      payload: { reason: "lead is blocked" },
    });
    return { status: "suppressed", reason: "lead is blocked" };
  }
  if (lead.unsubscribeStatus) {
    await recordLeadEvent({
      campaignId: lead.campaignId,
      campaignRunId: lead.campaignRunId,
      leadId,
      status: "Skipped",
      message: `Skipped ${lead.companyName}: recipient previously unsubscribed`,
      payload: { reason: "recipient previously unsubscribed" },
    });
    return { status: "suppressed", reason: "recipient previously unsubscribed" };
  }

  const suppressionMatches = await db
    .select()
    .from(suppressionEntries)
    .where(
      or(
        eq(suppressionEntries.email, lead.email),
        lead.domain ? eq(suppressionEntries.domain, lead.domain) : undefined
      )
    );
  if (suppressionMatches.length > 0) {
    await recordLeadEvent({
      campaignId: lead.campaignId,
      campaignRunId: lead.campaignRunId,
      leadId,
      status: "Skipped",
      message: `Skipped ${lead.companyName}: suppression list`,
      payload: { reason: suppressionMatches[0].reason },
    });
    return { status: "suppressed", reason: `on suppression list (${suppressionMatches[0].reason})` };
  }

  // Duplicate-send protection: never email the same address/domain twice
  // across ANY campaign, unless this exact lead is being explicitly
  // re-sent (retry action re-queues the SAME lead row, which is allowed).
  const alreadySent = await db
    .select({ id: leads.id })
    .from(leads)
    .where(
      and(
        ne(leads.id, lead.id),
        or(
          eq(leads.email, lead.email),
          lead.domain ? eq(leads.domain, lead.domain) : undefined
        ),
        eq(leads.emailStatus, "SENT"),
        // A simulated TEST_MODE send never reached anyone, so it must not
        // block a later real send to the same address/domain.
        eq(leads.isTestSend, false)
      )
    )
    .limit(1);
  if (alreadySent.length > 0) {
    await recordLeadEvent({
      campaignId: lead.campaignId,
      campaignRunId: lead.campaignRunId,
      leadId,
      status: "Skipped",
      message: `Skipped ${lead.companyName}: already emailed this address/domain`,
      payload: { reason: "already emailed this address/domain from another lead" },
    });
    return { status: "suppressed", reason: "already emailed this address/domain from another lead" };
  }

  // --- Build the message ----------------------------------------------
  const profile = await getEffectiveOutreachProfile();
  const unsubscribeUrl = `${env.APP_BASE_URL}/unsubscribe/${makeUnsubscribeToken(lead.id)}`;
  const plainBody = lead.emailPlainTextBody || lead.emailBody;
  const htmlBody = lead.emailHtmlBody || textToEmailHtml(plainBody);
  const text = `${plainBody}\n\n${renderComplianceFooterText(unsubscribeUrl, profile)}`;
  const html = `<div>${htmlBody}</div>${renderComplianceFooterHtml(unsubscribeUrl, profile)}`;

  const message: OutboundEmail = {
    to: lead.email,
    fromName: profile.fullName || env.EMAIL_FROM_NAME,
    fromAddress: profile.senderEmail || env.EMAIL_FROM_ADDRESS,
    replyTo: profile.replyToEmail || env.EMAIL_REPLY_TO || undefined,
    subject: lead.emailSubject,
    text,
    html,
    headers: { "List-Unsubscribe": `<${unsubscribeUrl}>` },
  };

  // Server-wide switch (Settings → Sending mode, falls back to env TEST_MODE) or the campaign flag.
  if ((await isTestMode()) || campaign.testMode) {
    return simulateTestSend(lead, campaign, text);
  }

  const provider = getConfiguredProvider();

  try {
    await db.update(leads).set({ emailStatus: "SENDING", updatedAt: new Date() }).where(eq(leads.id, leadId));
    await recordLeadEvent({
      campaignId: lead.campaignId,
      campaignRunId: lead.campaignRunId,
      leadId,
      status: "Sending Email",
      message: `Sending email to ${lead.email}`,
      payload: { to: lead.email, subject: lead.emailSubject },
    });

    const result = await provider.send(message);

    await db
      .update(leads)
      .set({
        emailStatus: "SENT",
        emailSentAt: new Date(),
        isTestSend: false,
        emailError: null,
        emailErrorCode: null,
        smtpResponse: result.response ?? null,
        emailFailedAt: null,
        lastError: null,
        failureStage: null,
        updatedAt: new Date(),
      })
      .where(eq(leads.id, leadId));

    await db.insert(emailEvents).values({
      leadId,
      type: "SENT",
      providerMessageId: result.providerMessageId,
      payload: {
        to: lead.email,
        subject: lead.emailSubject,
        body: text,
        providerResponse: result.response,
        accepted: result.accepted,
        rejected: result.rejected,
      },
    });

    await recordLeadEvent({
      campaignId: lead.campaignId,
      campaignRunId: lead.campaignRunId,
      leadId,
      status: "Email Sent",
      message: `Email sent successfully to ${lead.email}`,
      payload: {
        to: lead.email,
        subject: lead.emailSubject,
        body: text,
        providerMessageId: result.providerMessageId,
        providerResponse: result.response,
        accepted: result.accepted,
        rejected: result.rejected,
      },
    });

    await db
      .update(campaigns)
      .set({ emailsSent: campaign.emailsSent + 1, updatedAt: new Date() })
      .where(eq(campaigns.id, campaign.id));
    await syncCampaignRunStats(lead.campaignRunId);

    log.info({ leadId, providerMessageId: result.providerMessageId }, "email sent");
    return { status: "sent", providerMessageId: result.providerMessageId };
  } catch (err) {
    const details = emailErrorDetails(err);
    if (details.temporary) {
      const retryAfterMs = details.retryAfterMs ?? 10 * 60 * 1000;
      await db
        .update(leads)
        .set({
          emailStatus: "QUEUED",
          lastError: details.message,
          emailError: details.message,
          emailErrorCode: details.code,
          smtpResponse: details.smtpResponse,
          emailFailedAt: null,
          failureStage: null,
          retryCount: lead.retryCount + 1,
          updatedAt: new Date(),
        })
        .where(eq(leads.id, leadId));
      await recordLeadEvent({
        campaignId: lead.campaignId,
        campaignRunId: lead.campaignRunId,
        leadId,
        status: "Sending Email",
        message: `Email deferred for ${lead.email}`,
        payload: {
          error: details.message,
          code: details.code,
          smtpResponse: details.smtpResponse,
          retryAfterMs,
          to: lead.email,
          subject: lead.emailSubject,
        },
      });
      log.warn(
        { tag: "[EMAIL]", leadId, to: lead.email, error: details.message, code: details.code, retryAfterMs },
        "Temporary SMTP failure, deferring send"
      );
      await syncCampaignRunStats(lead.campaignRunId);
      return { status: "deferred", reason: details.message, retryAfterMs };
    }

    await db
      .update(leads)
      .set({
        emailStatus: "FAILED",
        lastError: details.message,
        emailError: details.message,
        emailErrorCode: details.code,
        smtpResponse: details.smtpResponse,
        emailFailedAt: new Date(),
        failureStage: "SMTP_SEND_FAILED",
        retryCount: lead.retryCount + 1,
        updatedAt: new Date(),
      })
      .where(eq(leads.id, leadId));
    await db.insert(emailEvents).values({
      leadId,
      type: "FAILED",
      payload: { error: details.message, code: details.code, smtpResponse: details.smtpResponse },
    });
    await recordLeadEvent({
      campaignId: lead.campaignId,
      campaignRunId: lead.campaignRunId,
      leadId,
      status: "Email Failed",
      message: `Email failed for ${lead.email}`,
      payload: { error: details.message, code: details.code, smtpResponse: details.smtpResponse, to: lead.email, subject: lead.emailSubject },
    });
    await db
      .update(campaigns)
      .set({ emailsFailed: campaign.emailsFailed + 1, updatedAt: new Date() })
      .where(eq(campaigns.id, campaign.id));
    await syncCampaignRunStats(lead.campaignRunId);
    log.error({ tag: "[EMAIL]", leadId, to: lead.email, error: details.message, code: details.code, smtpResponse: details.smtpResponse }, "Failed");
    return { status: "failed", error: details.message };
  }
}

async function markEmailFailed(leadId: string, message: string, code: string, smtpResponse: string | null) {
  await db
    .update(leads)
    .set({
      emailStatus: "FAILED",
      lastError: message,
      emailError: message,
      emailErrorCode: code,
      smtpResponse,
      emailFailedAt: new Date(),
      failureStage: "SMTP_SEND_FAILED",
      updatedAt: new Date(),
    })
    .where(eq(leads.id, leadId));
}

export async function unsubscribeLead(leadId: string): Promise<boolean> {
  const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
  if (!lead) return false;

  await db
    .update(leads)
    .set({ unsubscribeStatus: true, emailStatus: "UNSUBSCRIBED", updatedAt: new Date() })
    .where(eq(leads.id, leadId));

  await db.insert(suppressionEntries).values({
    email: lead.email,
    domain: lead.domain,
    reason: "recipient unsubscribed",
  });

  await db.insert(emailEvents).values({ leadId, type: "UNSUBSCRIBED" });

  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, lead.campaignId));
  if (campaign) {
    await db
      .update(campaigns)
      .set({ unsubscribed: campaign.unsubscribed + 1, updatedAt: new Date() })
      .where(eq(campaigns.id, campaign.id));
  }
  await syncCampaignRunStats(lead.campaignRunId);

  return true;
}
