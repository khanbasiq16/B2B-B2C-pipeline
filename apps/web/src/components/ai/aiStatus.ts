import type { BadgeTone } from "@/components/ui/Badge";
import type { AIProviderStatus } from "@/types";

export const AI_STATUS_LABEL: Record<AIProviderStatus, string> = {
  NOT_TESTED: "Not Tested",
  CONNECTED: "Connected",
  AUTH_ERROR: "Invalid Key",
  INSUFFICIENT_CREDITS: "Billing Required",
  MODEL_NOT_FOUND: "Model Not Available",
  RATE_LIMIT: "Rate Limited",
  WORKSPACE_ERROR: "Configuration Error",
  CONFIG_REQUIRED: "Configuration Required",
  PERMISSION_ERROR: "Permission Denied",
  ERROR: "Error",
};

export const AI_STATUS_TONE: Record<AIProviderStatus, BadgeTone> = {
  NOT_TESTED: "neutral",
  CONNECTED: "success",
  AUTH_ERROR: "danger",
  INSUFFICIENT_CREDITS: "warning",
  MODEL_NOT_FOUND: "warning",
  RATE_LIMIT: "warning",
  WORKSPACE_ERROR: "danger",
  CONFIG_REQUIRED: "warning",
  PERMISSION_ERROR: "danger",
  ERROR: "danger",
};

/** Statuses that block activation — the provider cannot serve requests. */
export const BLOCKING_STATUSES: AIProviderStatus[] = [
  "AUTH_ERROR",
  "MODEL_NOT_FOUND",
  "WORKSPACE_ERROR",
  "CONFIG_REQUIRED",
  "PERMISSION_ERROR",
];

/** Human-readable label for the pipeline stage a lead failed at. */
export const FAILURE_STAGE_LABEL: Record<string, string> = {
  SCRAPING_FAILED: "Scraping Failed",
  EMAIL_DISCOVERY_FAILED: "Email Discovery Failed",
  AI_ANALYSIS_FAILED: "AI Analysis Failed",
  AI_EMAIL_GENERATION_FAILED: "AI Generation Failed",
  EMAIL_VALIDATION_FAILED: "Content Validation Failed",
  SMTP_SEND_FAILED: "Email Delivery Failed",
};

/** True when the failure came from the AI provider rather than the mail server. */
export function isAIFailure(stage: string | null | undefined): boolean {
  return stage === "AI_ANALYSIS_FAILED" || stage === "AI_EMAIL_GENERATION_FAILED";
}
