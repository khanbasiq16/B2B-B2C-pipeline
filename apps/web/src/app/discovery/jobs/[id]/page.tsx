"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { DashboardShell } from "@/components/layout/DashboardShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { Badge } from "@/components/ui/Badge";
import { Button, buttonClass } from "@/components/ui/Button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/Card";
import { ErrorState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { JobActions } from "@/components/leadDatabase/JobActions";
import { LiveLog } from "@/components/leadDatabase/LiveLog";
import { DiscoveryPipeline } from "@/components/leadDatabase/DiscoveryPipeline";
import { JobStatusBadge, locationText, sourceLabel } from "@/components/leadDatabase/labels";
import { apiFetch, ApiError } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useAuthGuard } from "@/lib/useAuthGuard";
import type { DiscoveryJob, DiscoveryJobStats } from "@/types";

interface JobDetail {
  job: DiscoveryJob;
  stats: DiscoveryJobStats;
  sources: { id: string; sourceId: string; status: string; recordsFound: number; error: string | null; startedAt: string | null; completedAt: string | null }[];
  results: {
    id: string;
    sourceId: string;
    businessLeadId: string | null;
    companyName: string | null;
    domain: string | null;
    crawlStatus: string | null;
    crawlError: string | null;
    outcome: string;
    skipReason: string | null;
    relevance: number | null;
    relevanceReasons: string[] | null;
    leadStatus: LeadStatus | null;
    businessCategory: string | null;
    businessLabel: string | null;
    industry: string | null;
    businessTypeConfidence: number | null;
    countryStatus: string | null;
    countryConfidence: number | null;
    contactQuality: number | null;
    decision: string | null;
    countrySummary: string | null;
    foundVia: string | null;
    createdAt: string;
  }[];
  plan?: { queries: string[]; knowledgeQueries?: string[]; industry?: string; lookingFor?: string };
}

type LeadStatus = "QUALIFIED" | "REJECTED" | "NEEDS_REVIEW" | "PARTIALLY_ENRICHED" | "CONTACT_MISSING" | "CRAWL_FAILED";
const STATUS_TONE: Record<LeadStatus, "success" | "info" | "warning" | "neutral" | "danger" | "accent"> = {
  QUALIFIED: "success",
  PARTIALLY_ENRICHED: "accent",
  NEEDS_REVIEW: "warning",
  CONTACT_MISSING: "info",
  CRAWL_FAILED: "danger",
  REJECTED: "neutral",
};
const COUNTRY_TONE: Record<string, "success" | "info" | "warning" | "neutral" | "danger"> = { CONFIRMED: "success", LIKELY: "info", UNKNOWN: "warning", MISMATCH: "danger" };

const OUTCOME_TONE: Record<string, "success" | "info" | "warning" | "neutral"> = { CREATED: "success", MERGED: "info", FLAGGED: "warning", SKIPPED: "neutral" };

export default function DiscoveryJobPage() {
  const ready = useAuthGuard();
  const { id } = useParams<{ id: string }>();
  if (!ready) return null;
  return (
    <DashboardShell breadcrumbs={[{ label: "Lead Discovery", href: "/discovery" }, { label: "Jobs", href: "/discovery/jobs" }, { label: "Job" }]}>
      <Content id={id} />
    </DashboardShell>
  );
}

function Stat({ label, value }: { label: string; value: number | undefined }) {
  return (
    <div className="rounded-lg border border-line px-4 py-3">
      <p className="text-sm text-ink-subtle">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums text-ink">{value ?? 0}</p>
    </div>
  );
}

function Content({ id }: { id: string }) {
  const router = useRouter();
  const [data, setData] = useState<JobDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rechecking, setRechecking] = useState(false);
  const [statusFilter, setStatusFilter] = useState<LeadStatus | "ALL">("ALL");

  async function recheck() {
    setRechecking(true);
    try {
      await apiFetch(`/api/lead-database/jobs/${id}/requalify`, { method: "POST" });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Re-check failed");
    } finally {
      setRechecking(false);
    }
  }

  const load = useCallback(async () => {
    try {
      setData(await apiFetch<JobDetail>(`/api/lead-database/jobs/${id}`));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load job");
    }
  }, [id]);

  useEffect(() => {
    load();
    const t = setInterval(load, 4_000);
    return () => clearInterval(t);
  }, [load]);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <Skeleton className="h-64" />;
  const { job, stats } = data;

  return (
    <>
      <PageHeader
        title={job.name}
        subtitle={[[job.category ?? job.industry, ...job.keywords].filter(Boolean).join(", "), job.locations.map(locationText).join(" · ")].filter(Boolean).join(" — ")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <JobStatusBadge status={job.status} />
            <JobActions job={job} onChanged={load} onDeleted={() => router.push("/discovery/jobs")} />
            <Link href={`/discovery/leads?jobId=${job.id}`} className={buttonClass("primary", "md")}>
              View leads
            </Link>
          </div>
        }
      />

      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Businesses found" value={stats.discovered} />
        <Stat label="Websites crawled" value={stats.crawled} />
        <Stat label="Emails" value={stats.emails} />
        <Stat label="Phones" value={stats.phones} />
        <Stat label="Valid leads" value={stats.validLeads} />
        <Stat label="Duplicates" value={stats.duplicates} />
        <Stat label="Pending crawls" value={stats.pendingCrawl} />
        <Stat label="Failed URLs" value={stats.failedUrls} />
        <Stat label="Skipped records" value={stats.skipped} />
        <Stat label="Source errors" value={stats.errors} />
        <Stat label="Target" value={job.targetLeadCount} />
        <Stat label="Min score" value={job.minLeadScore} />
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Qualified" value={stats.qualified} />
        <Stat label="Partially enriched" value={stats.partiallyEnriched} />
        <Stat label="Needs review" value={stats.needsReview} />
        <Stat label="Contact missing" value={stats.contactMissing} />
        <Stat label="Crawl failed" value={stats.crawlFailed} />
        <Stat label="Rejected" value={stats.rejected} />
      </div>
      {data.plan?.lookingFor && (
        <p className="mt-2 text-sm text-ink-subtle">
          Industry: <span className="text-ink-muted">{data.plan.industry}</span> · looking for <span className="text-ink-muted">{data.plan.lookingFor}</span>
        </p>
      )}

      <DiscoveryPipeline job={job} stats={stats} sources={data.sources} queries={data.plan?.queries ?? []} />

      <LiveLog jobId={job.id} jobStatus={job.status} />

      {job.warnings.length > 0 && (
        <Card className="mt-5">
          <CardHeader>
            <CardTitle>Warnings</CardTitle>
          </CardHeader>
          <CardBody>
            <ul className="list-disc space-y-1 pl-5 text-sm text-ink-muted">
              {job.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </CardBody>
        </Card>
      )}

      <Card className="mt-5">
        <CardHeader>
          <CardTitle>Sources</CardTitle>
          <span className="text-sm text-ink-subtle">
            Started {formatDateTime(job.startedAt)} · finished {job.completedAt ? formatDateTime(job.completedAt) : "—"} · depth {job.maxDepth}, {job.maxPagesPerDomain} pages/site
          </span>
        </CardHeader>
        <ul className="divide-y divide-line">
          {data.sources.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <span className="min-w-0 flex-1 font-medium text-ink">{sourceLabel(s.sourceId)}</span>
              <Badge tone={s.status === "COMPLETED" ? "success" : s.status === "FAILED" ? "danger" : s.status === "SKIPPED" ? "warning" : "accent"}>{s.status}</Badge>
              <span className="text-sm tabular-nums text-ink-muted">{s.recordsFound} records</span>
              {s.error && <span className="w-full text-sm text-danger">{s.error}</span>}
            </li>
          ))}
        </ul>
      </Card>

      <Card className="mt-5">
        <CardHeader>
          <CardTitle>Latest results</CardTitle>
          <span className="text-sm text-ink-subtle">Every record each source returned, with the qualification decision and why.</span>
          <div className="ml-auto flex items-center gap-2">
            <select aria-label="Filter by status" className="h-8 rounded-md border border-line bg-surface px-2 text-sm text-ink" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as LeadStatus | "ALL")}>
              <option value="ALL">All statuses</option>
              {(Object.keys(STATUS_TONE) as LeadStatus[]).map((st) => (
                <option key={st} value={st}>
                  {st.replace("_", " ").toLowerCase()}
                </option>
              ))}
            </select>
            <Button type="button" size="sm" variant="secondary" onClick={recheck} disabled={rechecking || ["RUNNING", "QUEUED"].includes(job.status)} title="Re-classify every lead of this job with the current rules (no crawling)">
              {rechecking ? "Re-checking…" : "Re-check leads"}
            </Button>
          </div>
        </CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-base">
            <thead className="text-sm text-ink-subtle">
              <tr className="border-b border-line">
                <th className="px-5 py-2 font-medium">Business</th>
                <th className="px-3 py-2 font-medium">Source</th>
                <th className="px-3 py-2 font-medium">Decision</th>
                <th className="px-3 py-2 font-medium">Business type</th>
                <th className="px-3 py-2 font-medium">Industry</th>
                <th className="px-3 py-2 font-medium">Country</th>
                <th className="px-3 py-2 font-medium">Website crawl</th>
                <th className="px-5 py-2 font-medium">When</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data.results.filter((r) => statusFilter === "ALL" || r.leadStatus === statusFilter).map((r) => (
                <tr key={r.id}>
                  <td className="px-5 py-2.5">
                    {r.businessLeadId ? (
                      <Link href={`/discovery/leads?lead=${r.businessLeadId}`} className="text-ink hover:text-accent">
                        {r.companyName}
                      </Link>
                    ) : (
                      <span className="text-ink-subtle">—</span>
                    )}
                    {r.domain && <span className="block text-sm text-ink-subtle">{r.domain}</span>}
                  </td>
                  <td className="px-3 py-2.5 text-sm">{sourceLabel(r.sourceId)}</td>
                  <td className="max-w-[280px] px-3 py-2.5" title={(r.relevanceReasons ?? []).join("\n")}>
                    {r.leadStatus ? (
                      <Badge tone={STATUS_TONE[r.leadStatus]}>{r.leadStatus.replace("_", " ")}</Badge>
                    ) : (
                      <Badge tone={OUTCOME_TONE[r.outcome] ?? "neutral"}>{r.outcome === "SKIPPED" ? "REJECTED" : r.crawlStatus === "PENDING" ? "PENDING" : r.outcome}</Badge>
                    )}
                    <span className="block text-xs text-ink-subtle">{r.decision ?? r.skipReason ?? (r.outcome === "MERGED" ? "already known, merged" : "")}</span>
                    {r.foundVia && <span className="block text-xs text-ink-subtle">via “{r.foundVia}”</span>}
                  </td>
                  <td className="px-3 py-2.5 text-sm">
                    {r.businessLabel ?? <span className="text-ink-subtle">—</span>}
                    {r.businessTypeConfidence !== null && <span className="block text-xs text-ink-subtle">confidence {r.businessTypeConfidence}</span>}
                  </td>
                  <td className="px-3 py-2.5 text-sm">
                    {r.relevance === null ? (
                      <span className="text-ink-subtle">—</span>
                    ) : (
                      <span className={r.leadStatus === "REJECTED" ? "text-ink-subtle" : "text-ink"}>
                        {r.industry ?? "—"} <span className="tabular-nums">{r.relevance}</span>
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-sm" title={r.countrySummary ?? undefined}>
                    {r.countryStatus ? <Badge tone={COUNTRY_TONE[r.countryStatus] ?? "neutral"}>{r.countryStatus}</Badge> : <span className="text-ink-subtle">—</span>}
                  </td>
                  <td className="px-3 py-2.5 text-sm">
                    {r.crawlStatus ?? "—"}
                    {r.crawlError && <span className="block text-xs text-danger">{r.crawlError}</span>}
                  </td>
                  <td className="px-5 py-2.5 text-sm text-ink-subtle">{formatDateTime(r.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
