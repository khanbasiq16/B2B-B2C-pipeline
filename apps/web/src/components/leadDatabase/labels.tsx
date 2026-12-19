"use client";

import { Badge, type BadgeTone } from "@/components/ui/Badge";
import type { DiscoveryJob } from "@/types";

export const SOURCE_LABELS: Record<string, string> = {
  open_knowledge: "Wikipedia + Wikidata",
  local_index: "Our index",
  link_graph: "Link graph",
  url_list: "Website list",
  overpass: "OpenStreetMap",
  brave_search: "Brave Search",
  instagram_business: "Instagram",
};

export function sourceLabel(id: string) {
  return SOURCE_LABELS[id] ?? (id.startsWith("directory:") ? `Directory: ${id.slice(10)}` : id);
}

const JOB_TONE: Record<DiscoveryJob["status"], BadgeTone> = {
  PENDING: "neutral",
  QUEUED: "info",
  RUNNING: "accent",
  PAUSED: "warning",
  COMPLETED: "success",
  COMPLETED_WITH_WARNINGS: "warning",
  FAILED: "danger",
  CANCELLED: "neutral",
};

export function JobStatusBadge({ status }: { status: DiscoveryJob["status"] }) {
  return (
    <Badge tone={JOB_TONE[status] ?? "neutral"} dot pulse={status === "RUNNING"}>
      {status === "COMPLETED_WITH_WARNINGS" ? "Completed (warnings)" : status.charAt(0) + status.slice(1).toLowerCase()}
    </Badge>
  );
}

const EMAIL_TONE: Record<string, BadgeTone> = {
  MX_VALID: "success",
  SMTP_UNCONFIRMED: "success",
  DOMAIN_VALID: "info",
  SYNTAX_VALID: "neutral",
  ROLE_BASED: "info",
  UNKNOWN: "neutral",
  INVALID: "danger",
  DISPOSABLE: "danger",
};

export const EMAIL_STATUS_HELP: Record<string, string> = {
  MX_VALID: "Domain accepts mail (MX record). Not proof of delivery — no SMTP check is made.",
  DOMAIN_VALID: "Domain exists but publishes no MX record.",
  SYNTAX_VALID: "Well-formed; DNS could not be checked.",
  UNKNOWN: "Not validated yet.",
  INVALID: "Bad syntax or the domain does not exist.",
  DISPOSABLE: "Throwaway mailbox provider.",
};

export function EmailStatusBadge({ status }: { status: string }) {
  return (
    <Badge tone={EMAIL_TONE[status] ?? "neutral"} className="whitespace-nowrap">
      <span title={EMAIL_STATUS_HELP[status]}>{status.replace(/_/g, " ").toLowerCase()}</span>
    </Badge>
  );
}

const QUALITY_TONE: Record<string, BadgeTone> = { EXCELLENT: "success", GOOD: "info", AVERAGE: "warning", LOW: "neutral" };

export function ScoreBadge({ score, quality }: { score: number | null; quality: string | null }) {
  if (score === null) return <span className="text-ink-subtle">—</span>;
  return (
    <Badge tone={QUALITY_TONE[quality ?? ""] ?? "neutral"} className="tabular-nums">
      {score} · {(quality ?? "").toLowerCase()}
    </Badge>
  );
}

export function locationText(l: { city?: string | null; state?: string | null; country?: string | null; countryCode?: string | null }) {
  return [l.city, l.state, l.country ?? l.countryCode].filter(Boolean).join(", ");
}

/** Rough progress for the jobs table (finished jobs = 100%). */
export function jobProgress(j: DiscoveryJob): number {
  if (["COMPLETED", "COMPLETED_WITH_WARNINGS"].includes(j.status)) return 100;
  const found = j.stats.discovered ?? 0;
  const pct = j.targetLeadCount ? Math.min(95, Math.round((found / j.targetLeadCount) * 100)) : 0;
  return pct;
}
