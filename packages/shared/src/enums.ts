// Enums shared verbatim between the API/worker and the dashboard.
// Kept exactly as specified by the product requirements.

export enum ScrapeStatus {
  PENDING = "PENDING",
  SCRAPED = "SCRAPED",
  FAILED = "FAILED",
}

export enum PipelineStage {
  SCRAPING = "SCRAPING",
  QUALIFICATION = "QUALIFICATION",
  EMAIL_DISCOVERY = "EMAIL_DISCOVERY",
  EMAIL_GENERATION = "EMAIL_GENERATION",
  EMAIL_DELIVERY = "EMAIL_DELIVERY",
}

export enum PipelineStageStatus {
  PENDING = "PENDING",
  IN_PROGRESS = "IN_PROGRESS",
  COMPLETED = "COMPLETED",
  FAILED = "FAILED",
}

export enum QualificationStatus {
  PENDING = "PENDING",
  ANALYZING = "ANALYZING",
  QUALIFIED = "QUALIFIED",
  DISQUALIFIED = "DISQUALIFIED",
  FAILED = "FAILED",
}

export enum EmailStatus {
  NOT_READY = "NOT_READY",
  READY = "READY",
  QUEUED = "QUEUED",
  SENDING = "SENDING",
  SENT = "SENT",
  FAILED = "FAILED",
  REPLIED = "REPLIED",
  UNSUBSCRIBED = "UNSUBSCRIBED",
}

export enum CampaignStatus {
  DRAFT = "DRAFT",
  SCRAPING = "SCRAPING",
  ENRICHING = "ENRICHING",
  QUALIFYING = "QUALIFYING",
  GENERATING_EMAILS = "GENERATING_EMAILS",
  SENDING = "SENDING",
  PAUSED = "PAUSED",
  COMPLETED = "COMPLETED",
  COMPLETED_WITH_WARNINGS = "COMPLETED_WITH_WARNINGS",
  FAILED = "FAILED",
}

export enum EmailEventType {
  SENT = "SENT",
  OPENED = "OPENED",
  CLICKED = "CLICKED",
  BOUNCED = "BOUNCED",
  COMPLAINED = "COMPLAINED",
  REPLIED = "REPLIED",
  UNSUBSCRIBED = "UNSUBSCRIBED",
  FAILED = "FAILED",
}

export type EmailProviderName = "smtp";
