"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { DashboardShell } from "@/components/layout/DashboardShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { buttonClass } from "@/components/ui/Button";
import { Card, CardHeader, CardTitle } from "@/components/ui/Card";
import { ErrorState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { JobStatusBadge, sourceLabel } from "@/components/leadDatabase/labels";
import { apiFetch, ApiError } from "@/lib/api";
import { formatDateTime, formatNumber } from "@/lib/format";
import { useAuthGuard } from "@/lib/useAuthGuard";
import type { DiscoveryJob } from "@/types";

interface Overview {
  leads: { total: number; today: number; validEmails: number; invalidEmails: number; withPhone: number; duplicates: number; inCampaigns: number; flaggedDuplicates: number };
  jobs: { active: number; completed: number; failed: number };
}

export default function DiscoveryOverviewPage() {
  const ready = useAuthGuard();
  if (!ready) return null;
  return (
    <DashboardShell breadcrumbs={[{ label: "Lead Discovery" }]}>
      <Content />
    </DashboardShell>
  );
}

function Tile({ label, value, href }: { label: string; value: number | undefined; href?: string }) {
  const body = (
    <div className="rounded-xl border border-line bg-surface px-4 py-3.5 shadow-card transition-colors hover:border-line-strong">
      <p className="text-sm text-ink-subtle">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums text-ink">{value === undefined ? "—" : formatNumber(value)}</p>
    </div>
  );
  return href ? <Link href={href}>{body}</Link> : body;
}

function Content() {
  const [data, setData] = useState<Overview | null>(null);
  const [jobs, setJobs] = useState<DiscoveryJob[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [o, j] = await Promise.all([
        apiFetch<Overview>("/api/lead-database/overview"),
        apiFetch<{ jobs: DiscoveryJob[] }>("/api/lead-database/jobs?pageSize=8"),
      ]);
      setData(o);
      setJobs(j.jobs);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load overview");
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, [load]);

  return (
    <>
      <PageHeader
        title="Lead Discovery"
        subtitle="Find businesses from multiple sources, crawl their websites for public contacts, and add the best leads to campaigns."
        actions={
          <>
            <Link href="/discovery/custom" className={buttonClass("secondary", "lg", "h-10")}>
              <Plus size={15} /> Custom Crawler
            </Link>
            <Link href="/discovery/new" className={buttonClass("primary", "lg", "h-10")}>
              <Plus size={15} /> New Discovery
            </Link>
          </>
        }
      />
      {error && <ErrorState message={error} onRetry={load} className="mb-4" />}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Tile label="Leads in database" value={data?.leads.total} href="/discovery/leads" />
        <Tile label="Discovered today" value={data?.leads.today} />
        <Tile label="Valid emails" value={data?.leads.validEmails} href="/discovery/leads?emailStatus=MX_VALID" />
        <Tile label="Invalid emails" value={data?.leads.invalidEmails} href="/discovery/leads?emailStatus=INVALID" />
        <Tile label="With phone" value={data?.leads.withPhone} href="/discovery/leads?hasPhone=true" />
        <Tile label="Duplicates merged" value={data?.leads.duplicates} />
        <Tile label="Flagged for review" value={data?.leads.flaggedDuplicates} />
        <Tile label="Added to campaigns" value={data?.leads.inCampaigns} href="/discovery/leads?inCampaign=true" />
        <Tile label="Active jobs" value={data?.jobs.active} href="/discovery/jobs" />
        <Tile label="Completed / failed jobs" value={data ? data.jobs.completed + data.jobs.failed : undefined} href="/discovery/jobs" />
      </div>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Recent discovery jobs</CardTitle>
          <Link href="/discovery/jobs" className="ml-auto text-sm text-accent hover:underline">
            All jobs
          </Link>
        </CardHeader>
        {!jobs ? (
          <div className="p-5">
            <Skeleton className="h-24" />
          </div>
        ) : jobs.length === 0 ? (
          <p className="px-5 py-6 text-md text-ink-subtle">
            No jobs yet. <Link href="/discovery/new" className="text-accent hover:underline">Start a discovery</Link>.
          </p>
        ) : (
          <ul className="divide-y divide-line">
            {jobs.map((j) => (
              <li key={j.id}>
                <Link href={`/discovery/jobs/${j.id}`} className="flex flex-wrap items-center gap-3 px-5 py-3 hover:bg-surface-hover">
                  <span className="min-w-0 flex-1 truncate font-medium text-ink">{j.name}</span>
                  <span className="text-sm text-ink-subtle">{j.sources.map(sourceLabel).join(", ")}</span>
                  <span className="text-sm tabular-nums text-ink-muted">
                    {j.stats.discovered ?? 0} leads · {j.stats.emails ?? 0} emails
                  </span>
                  <JobStatusBadge status={j.status} />
                  <span className="text-sm text-ink-subtle">{formatDateTime(j.createdAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <p className="mt-4 text-xs text-ink-subtle">OpenStreetMap data © OpenStreetMap contributors, ODbL.</p>
    </>
  );
}
