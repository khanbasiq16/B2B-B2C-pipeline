"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ExternalLink, Search } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { LiveLog } from "@/components/leadDatabase/LiveLog";
import { apiFetch } from "@/lib/api";

interface CampaignDiscoveryJob {
  id: string;
  name: string;
  status: string;
  sources: string[];
  stats: Record<string, number>;
  currentRun: boolean;
  createdAt: string;
  completedAt: string | null;
}

const ACTIVE = ["PENDING", "QUEUED", "RUNNING", "PAUSED"];

function tone(status: string) {
  if (status === "COMPLETED") return "success" as const;
  if (status === "FAILED") return "danger" as const;
  if (ACTIVE.includes(status)) return "accent" as const;
  return "warning" as const;
}

/**
 * Lead Discovery as seen from a Lead Database campaign: the job it started for the
 * current run, its counters and its live log (with Copy). Leads it qualifies are added
 * to the campaign as they are found, so they also appear in the Leads tab.
 */
export function CampaignDiscoveryPanel({ campaignId, onLeadsChanged }: { campaignId: string; onLeadsChanged?: () => void }) {
  const [jobs, setJobs] = useState<CampaignDiscoveryJob[] | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await apiFetch<{ jobs: CampaignDiscoveryJob[] }>(`/api/campaigns/${campaignId}/discovery-jobs`);
      setJobs(r.jobs);
      setError(false);
    } catch {
      setError(true);
    }
  }, [campaignId]);

  const job = jobs?.find((j) => j.currentRun) ?? jobs?.[0] ?? null;
  const active = job ? ACTIVE.includes(job.status) : false;

  useEffect(() => {
    load();
    const t = setInterval(load, active ? 4_000 : 15_000);
    return () => clearInterval(t);
  }, [load, active]);

  // New qualified leads land in the campaign while the job runs: refresh the campaign too.
  const found = (job?.stats?.qualified ?? 0) + (job?.stats?.partiallyEnriched ?? 0);
  useEffect(() => {
    if (job) onLeadsChanged?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found, job?.status]);

  if (jobs === null) return error ? <p className="text-sm text-danger">Could not load Lead Discovery for this campaign.</p> : null;

  if (!job) {
    return (
      <section className="rounded-xl border border-line bg-surface p-5">
        <div className="flex items-center gap-2 text-md font-semibold text-ink">
          <Search size={15} /> Lead Discovery
        </div>
        <p className="mt-2 text-sm text-ink-muted">
          Press <strong className="text-ink">Start</strong> and this campaign runs Lead Discovery for its industry and location. Qualified
          businesses with a usable email are added here as they are found, and the live log appears below. Leads you added by hand
          from the Leads Database are used instead, without a new search.
        </p>
      </section>
    );
  }

  const s = job.stats ?? {};
  const counters: [string, number | undefined][] = [
    ["Found", s.discovered],
    ["Crawled", s.crawled],
    ["Qualified", s.qualified],
    ["Partially enriched", s.partiallyEnriched],
    ["Needs review", s.needsReview],
    ["Rejected", s.rejected],
  ];

  return (
    <section className="rounded-xl border border-line bg-surface">
      <div className="flex flex-wrap items-center gap-3 px-5 py-4">
        <Search size={16} className="text-accent" />
        <h2 className="text-lg font-semibold tracking-tight text-ink">Lead Discovery</h2>
        <Badge tone={tone(job.status)} dot={active} pulse={job.status === "RUNNING"}>
          {job.status.replace(/_/g, " ")}
        </Badge>
        <span className="text-sm text-ink-subtle">via {job.sources.join(", ") || "—"}</span>
        <span className="flex-1" />
        <Link href={`/discovery/jobs/${job.id}`} className="inline-flex items-center gap-1 text-sm text-accent hover:underline">
          Open job <ExternalLink size={12} />
        </Link>
      </div>
      <dl className="grid grid-cols-3 gap-px border-y border-line bg-line sm:grid-cols-6">
        {counters.map(([label, n]) => (
          <div key={label} className="bg-surface px-4 py-3">
            <dd className="tabular text-xl font-semibold leading-none text-ink">{n ?? 0}</dd>
            <dt className="mt-1.5 text-2xs font-medium uppercase tracking-wider text-ink-subtle">{label}</dt>
          </div>
        ))}
      </dl>
      <div className="p-5 pt-0">
        <LiveLog key={job.id} jobId={job.id} jobStatus={job.status} title="Lead Discovery live log" />
      </div>
    </section>
  );
}
