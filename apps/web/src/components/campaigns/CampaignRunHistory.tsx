"use client";

import { useEffect, useState } from "react";
import { ChevronDown, Loader2, RotateCcw } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { apiFetch } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDate } from "@/lib/format";
import { campaignStatusTone, campaignStatusLabel } from "@/lib/leadStatus";
import type { CampaignRun, CampaignScraperRun, Lead, LeadEvent } from "@/types";

interface RunDetail {
  run: CampaignRun;
  scraperRuns: CampaignScraperRun[];
  events: LeadEvent[];
  leads: Lead[];
}

function fmt(n: number) {
  return new Intl.NumberFormat().format(n);
}

export function CampaignRunHistory({
  campaignId,
  runs,
  currentRunId,
}: {
  campaignId: string;
  runs: CampaignRun[];
  currentRunId: string | null;
}) {
  const [openRunId, setOpenRunId] = useState<string | null>(runs[0]?.id ?? null);
  const [details, setDetails] = useState<Record<string, RunDetail>>({});
  const [loading, setLoading] = useState<string | null>(null);

  useEffect(() => {
    if (!openRunId && runs[0]?.id) setOpenRunId(runs[0].id);
  }, [openRunId, runs]);

  async function toggle(runId: string) {
    const next = openRunId === runId ? null : runId;
    setOpenRunId(next);
    if (!next || details[next]) return;
    setLoading(next);
    try {
      const data = await apiFetch<RunDetail>(`/api/campaigns/${campaignId}/runs/${next}`);
      setDetails((current) => ({ ...current, [next]: data }));
    } finally {
      setLoading(null);
    }
  }

  if (runs.length === 0) {
    return (
      <div className="rounded-xl border border-line bg-surface p-6 text-sm text-ink-muted">
        No campaign runs yet. Start the campaign to create the first run.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {runs.map((run) => {
        const detail = details[run.id];
        const expanded = openRunId === run.id;
        return (
          <article key={run.id} className="rounded-xl border border-line bg-surface">
            <button
              type="button"
              onClick={() => toggle(run.id)}
              className="flex w-full items-center gap-4 px-5 py-4 text-left"
            >
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
                <RotateCcw size={16} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-md font-semibold text-ink">Run #{run.runNumber}</h3>
                  {run.id === currentRunId && <Badge tone="accent">Current</Badge>}
                  <Badge tone={campaignStatusTone(run.status)}>{campaignStatusLabel(run.status)}</Badge>
                </div>
                <p className="mt-1 truncate text-sm text-ink-muted">
                  Started {run.startedAt ? formatDate(run.startedAt) : "not started"} - {fmt(run.leadsFound)} leads found
                </p>
              </div>
              {loading === run.id ? (
                <Loader2 size={16} className="animate-spin text-ink-muted" />
              ) : (
                <ChevronDown size={16} className={cn("text-ink-muted transition-transform", expanded && "rotate-180")} />
              )}
            </button>

            {expanded && (
              <div className="border-t border-line p-5">
                <div className="grid gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-6">
                  {[
                    ["Requested", run.leadsRequested],
                    ["Found", run.leadsFound],
                    ["Valid emails", run.validEmails],
                    ["Sent", run.emailsSent],
                    ["Failed", run.emailsFailed],
                    ["Replies", run.replies],
                  ].map(([label, value]) => (
                    <div key={label} className="bg-surface-raised p-3 text-center">
                      <p className="tabular text-lg font-semibold text-ink">{fmt(Number(value))}</p>
                      <p className="mt-1 text-2xs uppercase tracking-wider text-ink-subtle">{label}</p>
                    </div>
                  ))}
                </div>

                <div className="mt-4 grid gap-4 lg:grid-cols-2">
                  <div>
                    <h4 className="mb-2 text-sm font-semibold text-ink">Scraper runs</h4>
                    <div className="space-y-2">
                      {(detail?.scraperRuns ?? []).length === 0 ? (
                        <p className="rounded-lg border border-line bg-surface-raised p-3 text-sm text-ink-muted">No scraper run records yet.</p>
                      ) : (
                        detail!.scraperRuns.map((scraperRun) => (
                          <div key={scraperRun.id} className="rounded-lg border border-line bg-surface-raised p-3">
                            <div className="flex items-center justify-between gap-3">
                              <p className="truncate text-sm font-medium text-ink">{scraperRun.scraperName}</p>
                              <Badge tone={scraperRun.status === "FAILED" ? "danger" : scraperRun.status === "COMPLETED" ? "success" : "info"}>
                                {scraperRun.status}
                              </Badge>
                            </div>
                            <p className="mt-1 text-xs text-ink-subtle">
                              {fmt(scraperRun.uniqueLeadsAdded)} unique - {fmt(scraperRun.duplicatesMerged)} merged
                            </p>
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  <div>
                    <h4 className="mb-2 text-sm font-semibold text-ink">Recent events</h4>
                    <div className="space-y-2">
                      {(detail?.events ?? []).slice(0, 8).map((event) => (
                        <div key={event.id} className="rounded-lg border border-line bg-surface-raised p-3">
                          <p className="text-sm font-medium text-ink">{event.status}</p>
                          <p className="mt-1 text-sm text-ink-muted">{event.message}</p>
                        </div>
                      ))}
                      {detail && detail.events.length === 0 && (
                        <p className="rounded-lg border border-line bg-surface-raised p-3 text-sm text-ink-muted">No events recorded yet.</p>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
