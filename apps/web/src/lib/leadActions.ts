import type { Lead } from "@/types";

export type LeadActionId = "analyze" | "generate-email" | "send-email" | "retry" | "block";

export interface LeadActionSpec {
  id: LeadActionId;
  label: string;
  /** Present when the backend would reject this action for this lead. */
  disabledReason?: string;
}

/**
 * Mirrors the guards in apps/api/src/routes/leads.ts so the UI never offers an
 * action the API will 400 on. Keep these in lockstep with that file.
 */
export function leadActionSpecs(lead: Lead): LeadActionSpec[] {
  const canGenerate =
    lead.qualificationStatus === "QUALIFIED" &&
    lead.emailDiscoveryStatus === "COMPLETED" &&
    Boolean(lead.email);
  const canSend =
    canGenerate &&
    lead.emailGenerationStatus === "COMPLETED" &&
    (lead.emailStatus === "READY" || lead.emailStatus === "FAILED");
  const canRetry =
    lead.qualificationStatus === "FAILED" ||
    lead.emailDiscoveryStatus === "FAILED" ||
    lead.emailGenerationStatus === "FAILED" ||
    lead.emailStatus === "FAILED";

  return [
    { id: "analyze", label: "Analyze Lead" },
    {
      id: "generate-email",
      label: "Generate Email",
      disabledReason:
        lead.qualificationStatus !== "QUALIFIED"
          ? "Qualification must complete first"
          : lead.emailDiscoveryStatus !== "COMPLETED"
            ? "Email Discovery must complete first"
            : lead.email
              ? undefined
              : "This lead has no email address",
    },
    {
      id: "send-email",
      label: "Send Email",
      disabledReason: canSend ? undefined : `Email is ${lead.emailStatus.replace(/_/g, " ").toLowerCase()}, not ready to send`,
    },
    {
      id: "retry",
      label: "Retry Stage",
      disabledReason: canRetry ? undefined : "Nothing has failed for this lead",
    },
    { id: "block", label: "Block Lead" },
  ];
}

export interface PrimaryAction {
  kind: "action" | "open-drawer";
  actionId?: LeadActionId;
  label: string;
  /** Which drawer tab to land on when kind is "open-drawer". */
  tab?: "overview" | "email" | "activity";
  variant: "primary" | "secondary";
}

/**
 * The single contextual action shown on a row, so the row is never a wall of
 * six buttons. Everything else stays available in the overflow menu.
 */
export function primaryAction(lead: Lead): PrimaryAction {
  if (lead.emailStatus === "FAILED") {
    return { kind: "action", actionId: "retry", label: "Retry", variant: "secondary" };
  }
  if (lead.emailStatus === "READY") {
    return { kind: "action", actionId: "send-email", label: "Send Email", variant: "primary" };
  }
  if (lead.emailStatus === "SENT" || lead.emailStatus === "REPLIED") {
    return { kind: "open-drawer", label: "View Email", tab: "email", variant: "secondary" };
  }
  if (lead.qualificationStatus === "QUALIFIED" && lead.email && lead.emailStatus === "NOT_READY") {
    return { kind: "action", actionId: "generate-email", label: "Generate", variant: "secondary" };
  }
  return { kind: "open-drawer", label: "View", tab: "overview", variant: "secondary" };
}

/** Verb shown inside the button while the request is in flight. */
export const ACTION_PENDING_LABEL: Record<LeadActionId, string> = {
  analyze: "Analyzing…",
  "generate-email": "Generating…",
  "send-email": "Sending…",
  retry: "Retrying…",
  block: "Blocking…",
};

export const ACTION_SUCCESS_MESSAGE: Record<LeadActionId, string> = {
  analyze: "Analysis queued",
  "generate-email": "Email generation queued",
  "send-email": "Email sent",
  retry: "Retry started",
  block: "Lead blocked",
};
