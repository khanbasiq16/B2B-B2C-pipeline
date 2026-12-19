"use client";

import { AlertCircle, Star } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Tooltip } from "@/components/ui/Tooltip";
import { cn } from "@/lib/cn";
import { emailDisplayStatus, qualificationDisplayStatus } from "@/lib/leadStatus";
import type { Lead } from "@/types";

/** The single real failure reason stored for this lead, if any. Never invented. */
export function leadErrorText(lead: Lead): string | null {
  const parts = [lead.emailError ?? lead.lastError, lead.smtpResponse].filter(
    (part): part is string => Boolean(part)
  );
  if (parts.length === 0) return null;
  // smtpResponse is often already embedded in emailError; don't print it twice.
  return parts[1] && parts[0].includes(parts[1]) ? parts[0] : parts.join(" · ");
}

export function QualificationCell({ lead }: { lead: Lead }) {
  const status = qualificationDisplayStatus(lead);
  return (
    <Badge tone={status.tone} dot>
      {status.label}
    </Badge>
  );
}

export function EmailStatusCell({
  lead,
  onViewError,
}: {
  lead: Lead;
  onViewError?: (lead: Lead) => void;
}) {
  const status = emailDisplayStatus(lead);
  const error = leadErrorText(lead);

  if (lead.emailStatus !== "FAILED") {
    return (
      <Badge tone={status.tone} dot pulse={lead.emailStatus === "SENDING"}>
        {status.label}
      </Badge>
    );
  }

  return (
    <Tooltip
      side="left"
      content={
        <div className="space-y-1">
          <p className="font-medium text-danger">Email delivery failed</p>
          <p className="text-ink-muted">{error ?? "No error detail was recorded for this send."}</p>
          {onViewError && <p className="text-ink-subtle">Click to view full details</p>}
        </div>
      }
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onViewError?.(lead);
        }}
        className="group flex w-full min-w-0 flex-col items-start gap-1 text-left"
      >
        <Badge tone="danger" dot>
          Failed
        </Badge>
        {error && (
          <span className="flex w-full min-w-0 items-start gap-1 text-xs leading-tight text-ink-subtle transition-colors group-hover:text-danger">
            <AlertCircle size={10} className="mt-0.5 shrink-0" />
            <span className="line-clamp-2 min-w-0 break-all">{error}</span>
          </span>
        )}
      </button>
    </Tooltip>
  );
}

export function RatingCell({ lead }: { lead: Lead }) {
  if (lead.rating == null) return <span className="text-ink-subtle">—</span>;
  return (
    <div className="leading-tight">
      <div className="tabular flex items-center gap-1 font-medium text-ink">
        <Star size={12} className="fill-warning text-warning" />
        {lead.rating.toFixed(1)}
      </div>
      {lead.reviewCount != null && (
        <div className="tabular mt-0.5 text-xs text-ink-subtle">{lead.reviewCount} reviews</div>
      )}
    </div>
  );
}

export function OpportunityCell({ score }: { score: number | null }) {
  if (score == null) return <span className="text-ink-subtle">—</span>;
  const pct = Math.max(0, Math.min(100, score * 10));
  const tone = score >= 7 ? "bg-success" : score >= 4 ? "bg-warning" : "bg-ink-subtle";

  return (
    <div className="leading-tight">
      <div className="tabular font-medium text-ink">
        {score}
        <span className="text-ink-subtle">/10</span>
      </div>
      <div className="mt-1.5 h-1 w-12 overflow-hidden rounded-full bg-surface-hover">
        <div className={cn("h-full rounded-full transition-all", tone)} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
