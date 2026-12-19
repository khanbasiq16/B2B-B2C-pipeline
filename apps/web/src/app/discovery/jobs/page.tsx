"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { DashboardShell } from "@/components/layout/DashboardShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ErrorState } from "@/components/ui/EmptyState";
import { Pagination } from "@/components/ui/Pagination";
import { Skeleton } from "@/components/ui/Skeleton";
import { JobActions } from "@/components/leadDatabase/JobActions";
import { jobProgress, JobStatusBadge, locationText, sourceLabel } from "@/components/leadDatabase/labels";
import { apiFetch, ApiError } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useAuthGuard } from "@/lib/useAuthGuard";
import type { DiscoveryJob } from "@/types";

export default function DiscoveryJobsPage() {
  const ready = useAuthGuard();
  if (!ready) return null;
  return (
    <DashboardShell breadcrumbs={[{ label: "Lead Discovery", href: "/discovery" }, { label: "Jobs" }]}>
      <Content />
    </DashboardShell>
  );
}


function Content() {
  const [jobs, setJobs] = useState<DiscoveryJob[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await apiFetch<{ jobs: DiscoveryJob[]; total: number }>(`/api/lead-database/jobs?page=${page}&pageSize=25`);
      setJobs(d.jobs);
      setTotal(d.total);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load jobs");
    }
  }, [page]);

  useEffect(() => {
    load();
    const t = setInterval(load, 5_000);
    return () => clearInterval(t);
  }, [load]);

  return (
    <>
      <PageHeader
        title="Discovery Jobs"
        subtitle="Each job runs its sources independently; a failing source never stops the others."
        actions={
          <Link href="/discovery/new" className={buttonClass("primary", "lg", "h-10")}>
            <Plus size={15} /> New Discovery
          </Link>
        }
      />
      {error && <ErrorState message={error} onRetry={load} className="mb-4" />}
      <Card>
        {!jobs ? (
          <div className="p-5">
            <Skeleton className="h-40" />
          </div>
        ) : jobs.length === 0 ? (
          <p className="px-5 py-8 text-md text-ink-subtle">No discovery jobs yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] text-left text-base">
              <thead className="text-sm text-ink-subtle">
                <tr className="border-b border-line">
                  <th className="px-5 py-2 font-medium">Job</th>
                  <th className="px-3 py-2 font-medium">Sources</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Progress</th>
                  <th className="px-3 py-2 text-right font-medium">Leads</th>
                  <th className="px-3 py-2 text-right font-medium">Emails</th>
                  <th className="px-3 py-2 text-right font-medium">Valid</th>
                  <th className="px-3 py-2 text-right font-medium">Dupes</th>
                  <th className="px-3 py-2 text-right font-medium">Errors</th>
                  <th className="px-3 py-2 font-medium">Started / done</th>
                  <th className="px-5 py-2 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {jobs.map((j) => (
                  <tr key={j.id} className="align-top">
                    <td className="px-5 py-3">
                      <Link href={`/discovery/jobs/${j.id}`} className="font-medium text-ink hover:text-accent">
                        {j.name}
                      </Link>
                      <p className="text-sm text-ink-subtle">{[j.category ?? j.industry, ...j.keywords].filter(Boolean).join(", ")}</p>
                      <p className="text-sm text-ink-subtle">{j.locations.map(locationText).join(" · ")}</p>
                    </td>
                    <td className="px-3 py-3 text-sm text-ink-muted">{j.sources.map(sourceLabel).join(", ")}</td>
                    <td className="px-3 py-3">
                      <JobStatusBadge status={j.status} />
                    </td>
                    <td className="px-3 py-3">
                      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-surface-hover">
                        <div className="h-full bg-accent" style={{ width: `${jobProgress(j)}%` }} />
                      </div>
                      <p className="mt-1 text-xs text-ink-subtle">
                        {j.stats.discovered ?? 0} / {j.targetLeadCount} · {j.stats.pendingCrawl ?? 0} crawling
                      </p>
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">{j.stats.discovered ?? 0}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{j.stats.emails ?? 0}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{j.stats.validLeads ?? 0}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{j.stats.duplicates ?? 0}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{(j.stats.errors ?? 0) + (j.stats.failedUrls ?? 0)}</td>
                    <td className="px-3 py-3 text-sm text-ink-subtle">
                      {formatDateTime(j.startedAt ?? j.createdAt)}
                      <br />
                      {j.completedAt ? formatDateTime(j.completedAt) : "—"}
                    </td>
                    <td className="px-5 py-3">
                      <JobActions job={j} onChanged={load} onDeleted={load} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {total > 25 && (
          <div className="border-t border-line px-5 py-3">
            <Pagination page={page} pageSize={25} total={total} onPageChange={setPage} />
          </div>
        )}
      </Card>
    </>
  );
}
