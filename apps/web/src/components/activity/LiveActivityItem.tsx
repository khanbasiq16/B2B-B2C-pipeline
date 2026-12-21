"use client";

import { AlertTriangle, Check, ChevronRight, Circle, Loader2, MinusCircle } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { CopyButton } from "@/components/ui/CopyButton";
import { cn } from "@/lib/cn";
import { formatTime } from "@/lib/format";
import { leadDisplayStatus } from "@/lib/leadStatus";
import type { Lead, LeadLog } from "@/types";

type StepState = "done" | "failed" | "active" | "skipped" | "pending";

interface Step {
  label: string;
  detail?: string | null;
  state: StepState;
}

/** Strict sequential pipeline stages derived purely from backend status columns. */
function stepsFor(lead: Lead): Step[] {
  const scrapeDone = lead.scrapeStatus === "SCRAPED";
  const scrapeFailed = lead.scrapeStatus === "FAILED";
  const scrapeState: StepState = scrapeDone ? "done" : scrapeFailed ? "failed" : "active";

  const qualDone = scrapeDone && lead.qualificationStatus === "QUALIFIED";
  const qualFailed = lead.qualificationStatus === "FAILED" || lead.qualificationStatus === "DISQUALIFIED";
  const qualActive = scrapeDone && lead.qualificationStatus === "ANALYZING";
  const qualState: StepState = qualDone ? "done" : qualFailed ? "failed" : qualActive ? "active" : "pending";

  const discoveryStatus = lead.emailDiscoveryStatus ?? "PENDING";
  const discoveryDone = qualDone && discoveryStatus === "COMPLETED";
  const discoveryFailed = qualDone && discoveryStatus === "FAILED";
  const discoveryActive = qualDone && discoveryStatus === "IN_PROGRESS";
  const discoveryState: StepState = discoveryDone
    ? "done"
    : discoveryFailed
      ? "failed"
      : discoveryActive
        ? "active"
        : "pending";

  const genStatus = lead.emailGenerationStatus ?? "PENDING";
  const genDone = discoveryDone && genStatus === "COMPLETED";
  const genFailed = discoveryDone && genStatus === "FAILED";
  const genActive = discoveryDone && genStatus === "IN_PROGRESS";
  const genState: StepState = genDone ? "done" : genFailed ? "failed" : genActive ? "active" : "pending";

  const sent = genDone && (lead.emailStatus === "SENT" || lead.emailStatus === "REPLIED");
  const deliveryFailed = genDone && lead.emailStatus === "FAILED";
  const deliveryActive = genDone && (lead.emailStatus === "SENDING" || lead.emailStatus === "QUEUED");
  const deliveryState: StepState = sent
    ? "done"
    : deliveryFailed
      ? "failed"
      : deliveryActive
        ? "active"
        : "pending";

  return [
    {
      label: "Lead Scraped",
      detail: scrapeDone ? "Completed" : scrapeFailed ? (lead.lastError ?? "Failed") : "In progress",
      state: scrapeState,
    },
    {
      label: "Qualification",
      detail: qualDone
        ? lead.websiteOpportunityScore != null
          ? `Completed · score ${lead.websiteOpportunityScore}/10`
          : "Completed"
        : qualFailed
          ? (lead.lastError ?? "Failed")
          : qualActive
            ? "In progress"
            : "Pending",
      state: qualState,
    },
    {
      label: "Email Discovery",
      detail: discoveryDone
        ? (lead.email ?? "Completed")
        : discoveryFailed
          ? (lead.emailDiscoveryError ?? lead.lastError ?? "Failed")
          : discoveryActive
            ? "In progress"
            : "Pending",
      state: discoveryState,
    },
    {
      label: "AI Email Generation",
      detail: genDone
        ? "Completed"
        : genFailed
          ? (lead.emailGenerationError ?? lead.lastError ?? "Failed")
          : genActive
            ? "In progress"
            : "Pending",
      state: genState,
    },
    {
      label: "Delivery",
      detail: sent
        ? `Completed${lead.emailSentAt ? ` · ${formatTime(lead.emailSentAt)}` : ""}`
        : deliveryFailed
          ? (lead.emailError ?? lead.lastError ?? "Failed")
          : deliveryActive
            ? "In progress"
            : genDone && lead.emailStatus === "READY"
              ? "Pending (ready to send)"
              : "Pending",
      state: deliveryState,
    },
  ];
}

const STEP_ICON: Record<StepState, React.ReactNode> = {
  done: <Check size={10} />,
  failed: <AlertTriangle size={10} />,
  active: <Loader2 size={10} className="animate-spin" />,
  skipped: <MinusCircle size={10} />,
  pending: <Circle size={4} className="fill-current" />,
};

const STEP_STYLE: Record<StepState, string> = {
  done: "border-success-border bg-success-soft text-success",
  failed: "border-danger-border bg-danger-soft text-danger",
  active: "border-accent-border bg-accent-soft text-accent",
  skipped: "border-line bg-surface-raised text-ink-subtle",
  pending: "border-line bg-surface-raised text-ink-subtle",
};

export function LiveActivityItem({
  log,
  open,
  onToggle,
}: {
  log: LeadLog;
  open: boolean;
  onToggle: () => void;
}) {
  const lead = log.lead;
  const status = leadDisplayStatus(lead);
  const lastEvent = log.events[log.events.length - 1];
  const time = lastEvent?.createdAt ?? lead.emailSentAt ?? lead.createdAt;

  const leadFailed =
    lead.scrapeStatus === "FAILED" ||
    lead.qualificationStatus === "FAILED" ||
    lead.qualificationStatus === "DISQUALIFIED" ||
    lead.emailDiscoveryStatus === "FAILED" ||
    lead.emailGenerationStatus === "FAILED" ||
    lead.emailStatus === "FAILED";
  const leadDone = lead.emailStatus === "SENT" || lead.emailStatus === "REPLIED";
  const headerState: StepState = leadDone ? "done" : leadFailed ? "failed" : "active";

  return (
    <li className="overflow-hidden rounded-xl border border-line bg-surface">
      <button
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-hover"
      >
        <span
          className={cn(
            "flex h-6 w-6 shrink-0 items-center justify-center rounded-full border",
            STEP_STYLE[headerState]
          )}
        >
          {leadDone ? (
            <Check size={12} />
          ) : leadFailed ? (
            <AlertTriangle size={11} />
          ) : (
            <Loader2 size={11} className="animate-spin" />
          )}
        </span>

        <span className="min-w-0 flex-1">
          <span className="block truncate text-md font-medium text-ink">{lead.companyName}</span>
          <span className="block truncate text-sm text-ink-subtle">
            {lead.emailDiscoveryStatus === "COMPLETED" && lead.email
              ? lead.email
              : lead.emailDiscoveryStatus === "FAILED"
                ? (lead.emailDiscoveryError ?? "No email found")
                : lead.emailDiscoveryStatus === "IN_PROGRESS"
                  ? "Discovering email…"
                  : "Email discovery pending"}
          </span>
        </span>

        <Badge tone={status.tone}>{status.label.toUpperCase()}</Badge>
        <span className="tabular hidden w-16 shrink-0 text-right text-sm text-ink-subtle sm:block">
          {formatTime(time)}
        </span>
        <ChevronRight
          size={15}
          className={cn("shrink-0 text-ink-subtle transition-transform duration-200", open && "rotate-90")}
        />
      </button>

      {open && (
        <div className="border-t border-line bg-surface-raised px-4 py-4">
          <ol className="space-y-0">
            {stepsFor(lead).map((step, i, all) => (
              <li key={step.label} className="relative flex gap-3 pb-4 last:pb-0">
                {i < all.length - 1 && (
                  <span className="absolute left-[10px] top-5 h-full w-px bg-line" aria-hidden />
                )}
                <span
                  className={cn(
                    "relative z-10 mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border",
                    STEP_STYLE[step.state]
                  )}
                >
                  {STEP_ICON[step.state]}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-md font-medium text-ink">{step.label}</p>
                  {step.detail && (
                    <p className="mt-0.5 break-words text-sm text-ink-muted">{step.detail}</p>
                  )}
                </div>
              </li>
            ))}
          </ol>

          {(lead.emailSubject || lead.emailBody) && (
            <div className="mt-4 overflow-hidden rounded-lg border border-line bg-surface">
              <div className="flex items-center gap-2 border-b border-line px-3.5 py-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-ink-subtle">
                  Subject
                </span>
                <span className="min-w-0 flex-1 truncate text-md text-ink">
                  {lead.emailSubject ?? "—"}
                </span>
                {lead.emailSubject && <CopyButton value={lead.emailSubject} label="Copy subject" />}
              </div>
              {lead.emailBody && (
                <>
                  <div className="flex items-center gap-2 border-b border-line px-3.5 py-2">
                    <span className="text-xs font-semibold uppercase tracking-wider text-ink-subtle">
                      Message
                    </span>
                    <span className="flex-1" />
                    <CopyButton value={lead.emailBody} label="Copy message" />
                  </div>
                  <pre className="scroll-thin max-h-64 overflow-auto whitespace-pre-wrap break-words px-3.5 py-3 font-sans text-sm leading-relaxed text-ink-muted">
                    {lead.emailBody}
                  </pre>
                </>
              )}
            </div>
          )}

          {log.events.length > 0 && (
            <div className="mt-4 space-y-1.5 border-t border-line pt-3">
              {log.events.map((event) => (
                <div key={event.id} className="flex items-start gap-2.5">
                  <span className="tabular w-14 shrink-0 text-sm text-ink-subtle">
                    {formatTime(event.createdAt)}
                  </span>
                  <span className="min-w-0 flex-1 break-words text-sm text-ink-muted">
                    {event.message}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </li>
  );
}
