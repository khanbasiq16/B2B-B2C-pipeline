"use client";

import { useMemo, useState } from "react";
import { Activity, ChevronsDownUp, ChevronsUpDown, Search } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { cn } from "@/lib/cn";
import { LiveActivityItem } from "./LiveActivityItem";
import { CopyTextButton } from "@/components/ui/CopyTextButton";
import type { LiveLogsResponse } from "@/types";

const COUNTERS: { key: keyof LiveLogsResponse["counters"]; label: string; tone: string }[] = [
  { key: "scraped", label: "Scraped", tone: "text-ink" },
  { key: "emailsFound", label: "Emails Found", tone: "text-[#a390ea]" },
  { key: "emailsSent", label: "Sent", tone: "text-accent" },
  { key: "failed", label: "Failed", tone: "text-danger" },
  { key: "skipped", label: "Skipped", tone: "text-ink-muted" },
];

/** Campaign activity as plain text: campaign-level events, then each lead's history. */
function activityText(logs: LiveLogsResponse): string {
  const line = (at: string, status: string, message: string) => `${new Date(at).toISOString()}  ${status.padEnd(16)} ${message}`;
  const out: string[] = [];
  if (logs.campaignEvents?.length) {
    out.push("== Campaign");
    for (const e of logs.campaignEvents) out.push(line(e.createdAt, e.status, e.message));
  }
  for (const l of logs.leadLogs) {
    out.push("", `== ${l.lead.companyName}${l.lead.email ? ` <${l.lead.email}>` : ""}`);
    for (const e of l.events) out.push(line(e.createdAt, e.status, e.message));
  }
  return out.join("\n").trim();
}

export function LiveActivityPanel({
  logs,
  live,
  title = "Live Activity",
}: {
  logs: LiveLogsResponse | null;
  live: boolean;
  title?: string;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    if (!logs) return [];
    const q = query.trim().toLowerCase();
    if (!q) return logs.leadLogs;
    return logs.leadLogs.filter(
      (log) =>
        log.lead.companyName.toLowerCase().includes(q) ||
        (log.lead.email ?? "").toLowerCase().includes(q)
    );
  }, [logs, query]);

  function toggle(id: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <section className="rounded-xl border border-line bg-surface">
      <div className="flex flex-wrap items-center gap-3 px-5 py-4">
        <h2 className="text-lg font-semibold tracking-tight text-ink">{title}</h2>
        {live ? (
          <Badge tone="accent" dot pulse>
            LIVE
          </Badge>
        ) : (
          <Badge tone="neutral">IDLE</Badge>
        )}
        <span className="flex-1" />
        <CopyTextButton getText={() => (logs ? activityText(logs) : "")} disabled={!logs || (logs.leadLogs.length === 0 && !logs.campaignEvents?.length)} />
        <Button size="sm" onClick={() => setExpanded(new Set(filtered.map((l) => l.lead.id)))}>
          <ChevronsUpDown size={12} />
          Expand All
        </Button>
        <Button size="sm" onClick={() => setExpanded(new Set())}>
          <ChevronsDownUp size={12} />
          Collapse All
        </Button>
      </div>

      <dl className="grid grid-cols-2 gap-px border-y border-line bg-line sm:grid-cols-5">
        {COUNTERS.map((counter) => (
          <div key={counter.key} className="bg-surface px-4 py-3">
            {logs ? (
              <dd className={cn("tabular text-xl font-semibold leading-none", counter.tone)}>
                {logs.counters[counter.key]}
              </dd>
            ) : (
              <Skeleton className="h-5 w-10" />
            )}
            <dt className="mt-1.5 text-2xs font-medium uppercase tracking-wider text-ink-subtle">
              {counter.label}
            </dt>
          </div>
        ))}
      </dl>

      <div className="p-5">
        <div className="relative mb-4">
          <Search
            size={14}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-subtle"
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by company or email…"
            className="h-10 w-full rounded-lg border border-line bg-surface-raised pl-9 pr-3 text-md text-ink transition-colors placeholder:text-ink-subtle hover:border-line-strong focus:border-accent focus:outline-none"
          />
        </div>

        {logs === null ? (
          <div className="space-y-2.5">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-[58px] rounded-xl" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<Activity size={18} />}
            title={query ? "No leads match that filter" : "No activity yet"}
            message={
              query
                ? "Try a different company name or email address."
                : "Once this campaign starts processing leads, each one appears here with its full pipeline history."
            }
          />
        ) : (
          <ul className="space-y-2.5">
            {filtered.map((log) => (
              <LiveActivityItem
                key={log.lead.id}
                log={log}
                open={expanded.has(log.lead.id)}
                onToggle={() => toggle(log.lead.id)}
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
