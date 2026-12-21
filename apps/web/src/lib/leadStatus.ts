import type { BadgeTone } from "@/components/ui/Badge";
import type { Campaign, Lead } from "@/types";

export interface DisplayStatus {
  label: string;
  tone: BadgeTone;
}

/**
 * Collapses a lead's three independent DB statuses into the single bucket the
 * table and drawer show. Order matters: the furthest-along outcome wins.
 */
export function leadDisplayStatus(lead: Lead): DisplayStatus {
  if (lead.emailStatus === "SENT") return { label: "Email Sent", tone: "success" };
  if (lead.emailStatus === "REPLIED") return { label: "Replied", tone: "success" };
  if (lead.emailStatus === "FAILED") return { label: "Failed", tone: "danger" };
  if (lead.emailStatus === "SENDING") return { label: "Sending", tone: "info" };
  if (lead.emailStatus === "QUEUED") return { label: "Queued", tone: "info" };
  if (lead.emailStatus === "READY") return { label: "Ready to Send", tone: "info" };
  if (lead.emailStatus === "UNSUBSCRIBED") return { label: "Unsubscribed", tone: "warning" };
  if (lead.blocked) return { label: "Blocked", tone: "warning" };
  if (lead.scrapeStatus === "FAILED") return { label: "Scrape Failed", tone: "danger" };
  if (lead.qualificationStatus === "FAILED") return { label: "Failed", tone: "danger" };
  if (lead.qualificationStatus === "DISQUALIFIED") {
    return lead.email ? { label: "Skipped", tone: "neutral" } : { label: "No Email", tone: "warning" };
  }
  if (lead.emailDiscoveryStatus === "FAILED") return { label: "No Email", tone: "danger" };
  if (lead.emailDiscoveryStatus === "IN_PROGRESS") return { label: "Finding Email", tone: "info" };
  if (lead.emailGenerationStatus === "FAILED") return { label: "Failed", tone: "danger" };
  if (lead.emailGenerationStatus === "IN_PROGRESS") return { label: "Generating", tone: "info" };
  if (lead.qualificationStatus === "QUALIFIED") {
    return lead.emailDiscoveryStatus === "COMPLETED" && lead.email
      ? { label: "Email Found", tone: "accent" }
      : { label: "Qualified", tone: "accent" };
  }
  if (lead.qualificationStatus === "ANALYZING") return { label: "Analyzing", tone: "info" };
  return { label: "Scraped", tone: "neutral" };
}

/**
 * The Qualification column reflects the qualification stage only — the email
 * stage has its own column, so merging them would show "Failed / Failed".
 */
export function qualificationDisplayStatus(lead: Lead): DisplayStatus {
  switch (lead.qualificationStatus) {
    case "QUALIFIED":
      return { label: "Qualified", tone: "success" };
    case "DISQUALIFIED":
      return lead.email
        ? { label: "Disqualified", tone: "neutral" }
        : { label: "No Email", tone: "warning" };
    case "ANALYZING":
      return { label: "Analyzing", tone: "info" };
    case "FAILED":
      return { label: "Failed", tone: "danger" };
    default:
      return { label: "Pending", tone: "neutral" };
  }
}

/** Status shown in the Emails views, where the row is always about an email. */
export function emailDisplayStatus(lead: Lead): DisplayStatus {
  switch (lead.emailStatus) {
    case "SENT":
      return { label: "Sent", tone: "success" };
    case "REPLIED":
      return { label: "Replied", tone: "success" };
    case "FAILED":
      return { label: "Failed", tone: "danger" };
    case "SENDING":
      return { label: "Sending", tone: "info" };
    case "QUEUED":
    case "READY":
      return { label: "Pending", tone: "info" };
    case "UNSUBSCRIBED":
      return { label: "Unsubscribed", tone: "warning" };
    default:
      return { label: "Not Ready", tone: "neutral" };
  }
}

/** Email statuses that mean "an email exists for this lead" — used by the Emails views. */
export const EMAIL_ACTIVITY_STATUSES = ["READY", "QUEUED", "SENDING", "SENT", "FAILED", "REPLIED", "UNSUBSCRIBED"];

const CAMPAIGN_TONES: Record<string, BadgeTone> = {
  DRAFT: "neutral",
  SCRAPING: "info",
  ENRICHING: "info",
  QUALIFYING: "info",
  GENERATING_EMAILS: "info",
  SENDING: "accent",
  PAUSED: "warning",
  COMPLETED: "success",
  COMPLETED_WITH_WARNINGS: "warning",
  FAILED: "danger",
};

export function campaignStatusTone(status: string): BadgeTone {
  return CAMPAIGN_TONES[status] ?? "neutral";
}

export function campaignStatusLabel(status: string): string {
  return status.replace(/_/g, " ");
}

type CampaignProgress = Pick<Campaign, "status" | "targetLeadCount" | "scrapedCount" | "liveStats">;

export function campaignFoundCount(campaign: CampaignProgress): number {
  return campaign.liveStats?.scraped ?? campaign.scrapedCount;
}

export function campaignHasTargetShortfall(campaign: CampaignProgress, found = campaignFoundCount(campaign)): boolean {
  return campaign.status === "COMPLETED" && campaign.targetLeadCount > 0 && found < campaign.targetLeadCount;
}

export function campaignEffectiveStatus(campaign: CampaignProgress, found = campaignFoundCount(campaign)): string {
  return campaignHasTargetShortfall(campaign, found) ? "COMPLETED_WITH_WARNINGS" : campaign.status;
}

/** A campaign is doing work right now (drives the LIVE indicator and fast polling). */
export function isCampaignActive(status: string): boolean {
  return ["SCRAPING", "ENRICHING", "QUALIFYING", "GENERATING_EMAILS", "SENDING"].includes(status);
}

/** Tone for the lead-event vocabulary defined in apps/api/src/services/leadEvents.ts */
export function eventTone(status: string): BadgeTone {
  if (["Email Sent", "Lead Found", "Email Found", "Lead Saved"].includes(status)) return "success";
  if (["Email Failed", "Error"].includes(status)) return "danger";
  if (["Skipped", "Email Missing"].includes(status)) return "warning";
  if (["Generating Email", "Sending Email", "Searching"].includes(status)) return "info";
  return "neutral";
}
