import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "../../db/client";
import { businessLeads, campaigns, leads, messageDeliveryEvents, outreachMessages, whatsappAccounts } from "../../db/schema";
import { getOutreachProfileFor } from "../../services/outreachProfile";
import { recordLeadEvent } from "../../services/leadEvents";
import { consentStates } from "../whatsapp/consent";
import { enqueueWhatsAppSend } from "../whatsapp/sendQueue";
import { generatePitch, type PitchLead } from "./pitch";

export type CampaignChannel = "EMAIL" | "WHATSAPP" | "MULTI_CHANNEL";
export const CAMPAIGN_CHANNELS: CampaignChannel[] = ["EMAIL", "WHATSAPP", "MULTI_CHANNEL"];

export const emailEnabled = (c: { channel: string }) => c.channel !== "WHATSAPP";
export const whatsappEnabled = (c: { channel: string }) => c.channel === "WHATSAPP" || c.channel === "MULTI_CHANNEL";

/** WhatsApp message statuses that still need a human or the send worker. */
export const WA_PENDING_STATUSES = ["GENERATED", "APPROVED", "QUEUED", "SENDING"];
const WA_FINAL_LOCKED = ["QUEUED", "SENDING", "SENT", "DELIVERED", "READ", "TEST_SENT"];

type Lead = typeof leads.$inferSelect;

/** Facts for the AI, from the campaign lead and its Lead Database record (the business's own site). */
export async function pitchLeadFor(lead: Lead): Promise<PitchLead> {
  let bl: Pick<typeof businessLeads.$inferSelect, "description" | "siteText" | "category" | "industry"> | undefined;
  if (lead.businessLeadId) {
    [bl] = await db
      .select({ description: businessLeads.description, siteText: businessLeads.siteText, category: businessLeads.category, industry: businessLeads.industry })
      .from(businessLeads)
      .where(eq(businessLeads.id, lead.businessLeadId));
  }
  const analysis = (lead.websiteAnalysis ?? {}) as { description?: string | null; services?: string[] };
  return {
    companyName: lead.companyName,
    website: lead.website,
    category: lead.category ?? bl?.category ?? bl?.industry ?? null,
    city: lead.city,
    state: lead.state,
    country: lead.country,
    contactName: lead.contactName,
    description: bl?.description ?? analysis.description ?? null,
    siteExcerpt: bl?.siteText ? bl.siteText.slice(0, 1500) : null,
    services: analysis.services ?? [],
  };
}

/** Generates (or regenerates) the WhatsApp draft for one campaign lead. Never sends. */
export async function generateWhatsAppDraft(campaignId: string, leadId: string, actor = "system") {
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
  if (!campaign || !lead) throw Object.assign(new Error("campaign or lead not found"), { status: 404 });
  if (!lead.whatsapp) throw Object.assign(new Error("lead has no published WhatsApp number"), { status: 400 });
  const [existing] = await db
    .select()
    .from(outreachMessages)
    .where(and(eq(outreachMessages.campaignId, campaignId), eq(outreachMessages.leadId, leadId), eq(outreachMessages.channel, "WHATSAPP")));
  if (existing && WA_FINAL_LOCKED.includes(existing.status)) {
    throw Object.assign(new Error(`message is already ${existing.status}; it can't be regenerated`), { status: 409 });
  }
  const profile = await getOutreachProfileFor(campaign.outreachProfileId);
  const pitch = await generatePitch("WHATSAPP", profile, await pitchLeadFor(lead), { campaignId, leadId, campaignRunId: lead.campaignRunId });
  const values = {
    campaignId,
    leadId,
    channel: "WHATSAPP",
    recipient: lead.whatsapp,
    subject: null,
    body: pitch.body,
    status: "GENERATED",
    whatsappAccountId: campaign.whatsappAccountId,
    generatedBy: pitch.model ? `${pitch.provider}/${pitch.model}` : null,
    edited: false,
    reviewedBy: null,
    reviewedAt: null,
    rejectReason: null,
    error: null,
    metadata: { generatedBy: actor, attempts: pitch.attempts },
    updatedAt: new Date(),
  };
  const [row] = await db
    .insert(outreachMessages)
    .values(values)
    .onConflictDoUpdate({ target: [outreachMessages.campaignId, outreachMessages.leadId, outreachMessages.channel], set: values })
    .returning();
  await recordLeadEvent({ campaignId, campaignRunId: lead.campaignRunId, leadId, status: "Generating Email", message: `WhatsApp draft generated for ${lead.companyName} (awaiting review)` });
  return row;
}

/** Records a generation that can't succeed, so the campaign stage can drain. */
export async function markWhatsAppDraftFailed(campaignId: string, leadId: string, error: string) {
  const [lead] = await db.select({ whatsapp: leads.whatsapp }).from(leads).where(eq(leads.id, leadId));
  const values = { campaignId, leadId, channel: "WHATSAPP", recipient: lead?.whatsapp ?? null, body: "", status: "FAILED", error: error.slice(0, 500), failedAt: new Date(), updatedAt: new Date() };
  await db
    .insert(outreachMessages)
    .values(values)
    .onConflictDoUpdate({
      target: [outreachMessages.campaignId, outreachMessages.leadId, outreachMessages.channel],
      set: values,
      where: sql`${outreachMessages.status} in ('GENERATED','FAILED')`,
    });
}

// ---------- review ----------

export type ReviewAction = "approve" | "reject";

export async function reviewEmails(campaignId: string, leadIds: string[], action: ReviewAction, actor: string, reason?: string | null) {
  if (!leadIds.length) return { updated: 0, queued: 0 };
  const rows = await db
    .update(leads)
    .set({ emailReview: action === "approve" ? "APPROVED" : "REJECTED", emailReviewedAt: new Date(), emailReviewedBy: actor, lastError: action === "reject" ? reason ?? "rejected in review" : null, updatedAt: new Date() })
    .where(
      and(
        eq(leads.campaignId, campaignId),
        inArray(leads.id, leadIds),
        eq(leads.emailStatus, "READY"),
        eq(leads.qualificationStatus, "QUALIFIED"),
        eq(leads.emailDiscoveryStatus, "COMPLETED"),
        eq(leads.emailGenerationStatus, "COMPLETED")
      )
    )
    .returning({ id: leads.id, campaignRunId: leads.campaignRunId });
  let queued = 0;
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  // Approving while the campaign is already sending queues the email right away.
  if (action === "approve" && campaign?.status === "SENDING") {
    const { sendEmailQueue } = await import("../../queues/queues");
    for (const r of rows) {
      await db.update(leads).set({ emailStatus: "QUEUED" }).where(eq(leads.id, r.id));
      await sendEmailQueue.add("send", { campaignId, campaignRunId: r.campaignRunId, leadId: r.id }, { jobId: `send-${r.id}-${r.campaignRunId ?? "legacy"}-approved` });
      queued++;
    }
  }
  if (action === "reject" && campaign?.status === "SENDING") {
    const { maybeAdvanceCampaign } = await import("../../queues/orchestrator");
    await maybeAdvanceCampaign(campaignId);
  }
  return { updated: rows.length, queued };
}

export async function reviewWhatsApp(campaignId: string, messageIds: string[], action: ReviewAction, actor: string, reason?: string | null) {
  if (!messageIds.length) return { updated: 0 };
  const rows = await db
    .update(outreachMessages)
    .set({
      status: action === "approve" ? "APPROVED" : "REJECTED",
      reviewedBy: actor,
      reviewedAt: new Date(),
      rejectReason: action === "reject" ? reason ?? null : null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(outreachMessages.campaignId, campaignId),
        inArray(outreachMessages.id, messageIds),
        eq(outreachMessages.channel, "WHATSAPP"),
        inArray(outreachMessages.status, action === "approve" ? ["GENERATED", "REJECTED"] : ["GENERATED", "APPROVED"]),
        sql`length(${outreachMessages.body}) > 0`
      )
    )
    .returning({ id: outreachMessages.id });
  for (const r of rows) await db.insert(messageDeliveryEvents).values({ messageId: r.id, status: action === "approve" ? "APPROVED" : "REJECTED", detail: { by: actor } });
  if (action === "reject") {
    const { maybeAdvanceCampaign } = await import("../../queues/orchestrator");
    await maybeAdvanceCampaign(campaignId);
  }
  return { updated: rows.length };
}

export async function editEmail(campaignId: string, leadId: string, subject: string, body: string, actor: string) {
  const [lead] = await db.select().from(leads).where(and(eq(leads.id, leadId), eq(leads.campaignId, campaignId)));
  if (!lead) throw Object.assign(new Error("lead not found"), { status: 404 });
  if (lead.emailStatus !== "READY") throw Object.assign(new Error(`email is ${lead.emailStatus}; only READY emails can be edited`), { status: 409 });
  const profile = await getOutreachProfileFor((await db.select({ p: campaigns.outreachProfileId }).from(campaigns).where(eq(campaigns.id, campaignId)))[0]?.p);
  const { appendSignatureHtml, appendSignatureText } = await import("../../services/emailRendering");
  await db
    .update(leads)
    .set({
      emailSubject: subject,
      emailBody: body,
      emailPlainTextBody: appendSignatureText(body, profile),
      emailHtmlBody: appendSignatureHtml(body, profile),
      // An edit needs a fresh approval.
      emailReview: lead.emailReview ? "PENDING" : null,
      emailReviewedBy: actor,
      emailReviewedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(leads.id, leadId));
}

export async function editWhatsApp(campaignId: string, messageId: string, body: string, actor: string) {
  const [m] = await db.select().from(outreachMessages).where(and(eq(outreachMessages.id, messageId), eq(outreachMessages.campaignId, campaignId)));
  if (!m) throw Object.assign(new Error("message not found"), { status: 404 });
  if (!["GENERATED", "APPROVED", "REJECTED"].includes(m.status)) throw Object.assign(new Error(`message is ${m.status}; it can't be edited`), { status: 409 });
  await db
    .update(outreachMessages)
    .set({ body, edited: true, status: "GENERATED", reviewedBy: actor, reviewedAt: new Date(), updatedAt: new Date() })
    .where(eq(outreachMessages.id, messageId));
}

/**
 * Queues the campaign's APPROVED WhatsApp messages. Each recipient must have a
 * recorded opt-in and no later opt-out; the others are marked and skipped.
 */
export async function queueApprovedWhatsApp(campaignId: string, actor: string) {
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!campaign) throw Object.assign(new Error("campaign not found"), { status: 404 });
  if (!whatsappEnabled(campaign)) throw Object.assign(new Error("this campaign has no WhatsApp channel"), { status: 400 });
  if (!campaign.whatsappAccountId) throw Object.assign(new Error("choose a WhatsApp account for this campaign first"), { status: 400 });
  if (["DRAFT", "PAUSED", "FAILED"].includes(campaign.status)) {
    throw Object.assign(new Error(`campaign is ${campaign.status}; start or resume it before sending`), { status: 409 });
  }
  const [account] = await db.select().from(whatsappAccounts).where(eq(whatsappAccounts.id, campaign.whatsappAccountId));
  if (!account) throw Object.assign(new Error("WhatsApp account not found"), { status: 400 });

  const approved = await db
    .select()
    .from(outreachMessages)
    .where(and(eq(outreachMessages.campaignId, campaignId), eq(outreachMessages.channel, "WHATSAPP"), eq(outreachMessages.status, "APPROVED")));
  const states = await consentStates("WHATSAPP", approved.map((m) => m.recipient ?? ""));
  let queued = 0;
  const blocked: { messageId: string; reason: string }[] = [];
  for (const m of approved) {
    const state = m.recipient ? states.get(m.recipient) ?? "UNKNOWN" : "UNKNOWN";
    if (state !== "OPTED_IN") {
      const reason = state === "OPTED_OUT" ? "Recipient opted out" : "No recorded consent for this number";
      await db.update(outreachMessages).set({ status: state === "OPTED_OUT" ? "OPTED_OUT" : "FAILED", error: reason, failedAt: new Date(), updatedAt: new Date() }).where(eq(outreachMessages.id, m.id));
      blocked.push({ messageId: m.id, reason });
      continue;
    }
    await db
      .update(outreachMessages)
      .set({ status: "QUEUED", whatsappAccountId: account.id, queuedAt: new Date(), testSend: campaign.testMode, updatedAt: new Date() })
      .where(eq(outreachMessages.id, m.id));
    await db.insert(messageDeliveryEvents).values({ messageId: m.id, status: "QUEUED", detail: { by: actor, testMode: campaign.testMode } });
    await enqueueWhatsAppSend(account.id, m.id);
    queued++;
  }
  await recordLeadEvent({
    campaignId,
    campaignRunId: campaign.currentCampaignRunId,
    status: "Sending Email",
    message: `${actor} queued ${queued} WhatsApp message(s)${campaign.testMode ? " in TEST mode (simulated, nothing sent)" : ""}; ${blocked.length} blocked (no consent / opted out)`,
  });
  if (blocked.length) {
    const { maybeAdvanceCampaign } = await import("../../queues/orchestrator");
    await maybeAdvanceCampaign(campaignId);
  }
  return { queued, blocked, accountStatus: account.status, testMode: campaign.testMode };
}

// ---------- listing & stats ----------

export async function campaignOutreachStats(campaignId: string) {
  const email = await db
    .select({ status: leads.emailStatus, review: leads.emailReview, n: sql<number>`count(*)::int` })
    .from(leads)
    .where(and(eq(leads.campaignId, campaignId), isNotNull(leads.emailSubject)))
    .groupBy(leads.emailStatus, leads.emailReview);
  const wa = await db
    .select({ status: outreachMessages.status, n: sql<number>`count(*)::int` })
    .from(outreachMessages)
    .where(and(eq(outreachMessages.campaignId, campaignId), eq(outreachMessages.channel, "WHATSAPP")))
    .groupBy(outreachMessages.status);
  const replies = await db
    .select({ n: sql<number>`count(distinct ${messageDeliveryEvents.messageId})::int` })
    .from(messageDeliveryEvents)
    .innerJoin(outreachMessages, eq(outreachMessages.id, messageDeliveryEvents.messageId))
    .where(and(eq(outreachMessages.campaignId, campaignId), eq(messageDeliveryEvents.status, "REPLIED")));
  const emailBy = (pred: (r: (typeof email)[number]) => boolean) => email.filter(pred).reduce((s, r) => s + r.n, 0);
  const waBy = (...s: string[]) => wa.filter((r) => s.includes(r.status)).reduce((t, r) => t + r.n, 0);
  return {
    email: {
      generated: emailBy(() => true),
      pendingReview: emailBy((r) => r.status === "READY" && r.review === "PENDING"),
      approved: emailBy((r) => r.review === "APPROVED"),
      rejected: emailBy((r) => r.review === "REJECTED"),
      queued: emailBy((r) => r.status === "QUEUED" || r.status === "SENDING"),
      sent: emailBy((r) => r.status === "SENT"),
      failed: emailBy((r) => r.status === "FAILED"),
      replied: emailBy((r) => r.status === "REPLIED"),
      unsubscribed: emailBy((r) => r.status === "UNSUBSCRIBED"),
    },
    whatsapp: {
      generated: waBy("GENERATED", "APPROVED", "REJECTED", "QUEUED", "SENDING", "SENT", "DELIVERED", "READ", "FAILED", "OPTED_OUT", "TEST_SENT"),
      pendingReview: waBy("GENERATED"),
      approved: waBy("APPROVED"),
      rejected: waBy("REJECTED"),
      queued: waBy("QUEUED", "SENDING"),
      // SENT = accepted by WhatsApp; DELIVERED/READ only from delivery receipts.
      sent: waBy("SENT", "DELIVERED", "READ"),
      delivered: waBy("DELIVERED", "READ"),
      read: waBy("READ"),
      failed: waBy("FAILED"),
      optedOut: waBy("OPTED_OUT"),
      testSent: waBy("TEST_SENT"),
      replied: replies[0]?.n ?? 0,
    },
  };
}

/** Review queue for a campaign: generated emails and WhatsApp drafts, with consent status. */
export async function listReviewItems(campaignId: string, opts: { channel?: "EMAIL" | "WHATSAPP"; status?: string; limit: number; offset: number }) {
  const out: { email: unknown[]; whatsapp: unknown[] } = { email: [], whatsapp: [] };
  if (opts.channel !== "WHATSAPP") {
    const rows = await db
      .select({
        leadId: leads.id,
        companyName: leads.companyName,
        email: leads.email,
        website: leads.website,
        subject: leads.emailSubject,
        body: leads.emailBody,
        emailStatus: leads.emailStatus,
        review: leads.emailReview,
        reviewedBy: leads.emailReviewedBy,
        generatedAt: leads.emailGeneratedAt,
        aiModel: leads.aiModel,
        lastError: leads.lastError,
      })
      .from(leads)
      .where(
        and(
          eq(leads.campaignId, campaignId),
          isNotNull(leads.emailSubject),
          opts.status === "PENDING" ? and(eq(leads.emailStatus, "READY"), eq(leads.emailReview, "PENDING")) : opts.status ? eq(leads.emailReview, opts.status) : undefined
        )
      )
      .orderBy(leads.companyName)
      .limit(opts.limit)
      .offset(opts.offset);
    out.email = rows;
  }
  if (opts.channel !== "EMAIL") {
    const rows = await db
      .select({
        id: outreachMessages.id,
        leadId: outreachMessages.leadId,
        companyName: leads.companyName,
        website: leads.website,
        recipient: outreachMessages.recipient,
        body: outreachMessages.body,
        status: outreachMessages.status,
        edited: outreachMessages.edited,
        reviewedBy: outreachMessages.reviewedBy,
        error: outreachMessages.error,
        sentAt: outreachMessages.sentAt,
        deliveredAt: outreachMessages.deliveredAt,
        readAt: outreachMessages.readAt,
        generatedBy: outreachMessages.generatedBy,
        testSend: outreachMessages.testSend,
      })
      .from(outreachMessages)
      .innerJoin(leads, eq(leads.id, outreachMessages.leadId))
      .where(and(eq(outreachMessages.campaignId, campaignId), eq(outreachMessages.channel, "WHATSAPP"), opts.status ? eq(outreachMessages.status, opts.status === "PENDING" ? "GENERATED" : opts.status) : undefined))
      .orderBy(leads.companyName)
      .limit(opts.limit)
      .offset(opts.offset);
    const states = await consentStates("WHATSAPP", rows.map((r) => r.recipient ?? ""));
    out.whatsapp = rows.map((r) => ({ ...r, consent: r.recipient ? states.get(r.recipient) ?? "UNKNOWN" : "UNKNOWN" }));
  }
  return out;
}

/** Leads in the campaign with a published WhatsApp number, their draft state and consent. */
export async function whatsappEligibility(campaignId: string) {
  const rows = await db
    .select({ leadId: leads.id, companyName: leads.companyName, whatsapp: leads.whatsapp, phone: leads.phone, qualificationStatus: leads.qualificationStatus })
    .from(leads)
    .where(eq(leads.campaignId, campaignId));
  const states = await consentStates("WHATSAPP", rows.map((r) => r.whatsapp ?? ""));
  return rows.map((r) => ({
    ...r,
    consent: r.whatsapp ? states.get(r.whatsapp) ?? "UNKNOWN" : null,
    eligible: Boolean(r.whatsapp) && states.get(r.whatsapp!) === "OPTED_IN",
    reason: !r.whatsapp
      ? r.phone
        ? "Has a phone number but no published WhatsApp link — not assumed to be on WhatsApp"
        : "No WhatsApp number"
      : states.get(r.whatsapp) === "OPTED_OUT"
        ? "Opted out"
        : states.get(r.whatsapp) === "OPTED_IN"
          ? null
          : "No recorded consent yet",
  }));
}
