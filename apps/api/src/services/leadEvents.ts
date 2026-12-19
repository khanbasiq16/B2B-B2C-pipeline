import { db } from "../db/client";
import { leadEvents } from "../db/schema";
import { logger } from "../lib/logger";

const log = logger.child({ module: "leadEvents" });

export type LeadEventStatus =
  | "Searching"
  | "Lead Found"
  | "Email Found"
  | "Email Missing"
  | "Generating Email"
  | "Sending Email"
  | "Email Sent"
  | "Email Failed"
  | "Lead Saved"
  | "Campaign Updated"
  | "Skipped"
  | "Error";

export async function recordLeadEvent(input: {
  campaignId: string;
  campaignRunId?: string | null;
  leadId?: string | null;
  status: LeadEventStatus;
  message: string;
  payload?: Record<string, unknown>;
}) {
  try {
    await db.insert(leadEvents).values({
      campaignId: input.campaignId,
      campaignRunId: input.campaignRunId ?? null,
      leadId: input.leadId ?? null,
      status: input.status,
      message: input.message,
      payload: input.payload,
    });
  } catch (err) {
    log.warn({ err, campaignId: input.campaignId, leadId: input.leadId, status: input.status }, "failed to record lead event");
  }
}
