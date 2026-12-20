"use client";

import { Check, Loader2 } from "lucide-react";
import { Card, CardHeader, CardTitle } from "@/components/ui/Card";
import type { DiscoveryJob, DiscoveryJobStats } from "@/types";

interface Props {
  job: DiscoveryJob;
  stats: DiscoveryJobStats;
  sources: { status: string }[];
  queries: string[];
}

type State = "done" | "active" | "waiting";

const TERMINAL = ["COMPLETED", "COMPLETED_WITH_WARNINGS", "FAILED", "CANCELLED"];
const SOURCE_DONE = ["COMPLETED", "FAILED", "SKIPPED"];

/** The discovery process as steps with live counts: search → websites → crawl → contacts → dedupe → relevance → saved. */
export function DiscoveryPipeline({ job, stats, sources, queries }: Props) {
  const finished = TERMINAL.includes(job.status);
  const searching = !finished && sources.some((s) => !SOURCE_DONE.includes(s.status));
  const crawling = !finished && (stats.pendingCrawl ?? 0) > 0;
  const opened = (stats.crawled ?? 0) + (stats.failedUrls ?? 0);
  const relevanceOn = (job.minRelevance ?? 0) > 0;
  const after = (busy: boolean, started: boolean): State => (busy ? "active" : started || finished ? "done" : "waiting");

  const steps: { label: string; detail: string; state: State }[] = [
    { label: "Generating search queries", detail: `${queries.length} phrasing(s)`, state: "done" },
    { label: "Searching", detail: `${sources.filter((s) => SOURCE_DONE.includes(s.status)).length}/${sources.length} source(s) done`, state: searching ? "active" : "done" },
    { label: "Search results pre-checked", detail: `${stats.results ?? 0} result(s), ${stats.skipped ?? 0} rejected before crawling (unrelated, directories, no site)`, state: after(searching, (stats.results ?? 0) > 0) },
    { label: "Business websites identified", detail: `${stats.discovered ?? 0} business(es)${stats.viaLinks ? `, ${stats.viaLinks} via links` : ""}`, state: after(searching, (stats.discovered ?? 0) > 0) },
    { label: "Opening & crawling websites", detail: `${stats.crawled ?? 0} crawled, ${stats.failedUrls ?? 0} failed, ${stats.pendingCrawl ?? 0} waiting`, state: after(crawling, opened > 0) },
    { label: "Extracting contacts", detail: `${stats.emails ?? 0} with email, ${stats.phones ?? 0} with phone`, state: after(crawling, opened > 0) },
    { label: "Deduplicating", detail: `${stats.duplicates ?? 0} merged/flagged`, state: after(crawling, opened > 0) },
    {
      label: "Classifying industry, type & country",
      detail: relevanceOn
        ? `${stats.qualified ?? 0} qualified, ${stats.needsReview ?? 0} to review, ${(stats.contactMissing ?? 0) + (stats.crawlFailed ?? 0) + (stats.partiallyEnriched ?? 0)} incomplete, ${stats.rejected ?? 0} rejected`
        : "filter off for this job (still classified)",
      state: after(crawling, (stats.qualified ?? 0) + (stats.rejected ?? 0) + (stats.needsReview ?? 0) > 0),
    },
    { label: "Qualified leads saved", detail: `${stats.qualified ?? 0} qualified, ${stats.validLeads ?? 0} with a usable email`, state: finished ? "done" : (stats.qualified ?? 0) > 0 ? "active" : "waiting" },
  ];

  return (
    <Card className="mt-5">
      <CardHeader>
        <CardTitle>Discovery pipeline</CardTitle>
      </CardHeader>
      <ol className="grid gap-px bg-line sm:grid-cols-3 lg:grid-cols-5">
        {steps.map((s, i) => (
          <li key={s.label} className="flex gap-3 bg-surface-raised px-4 py-3">
            <span
              className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs ${
                s.state === "done" ? "bg-success-soft text-success" : s.state === "active" ? "bg-accent-soft text-accent" : "bg-surface text-ink-subtle"
              }`}
              aria-hidden
            >
              {s.state === "done" ? <Check size={12} /> : s.state === "active" ? <Loader2 size={12} className="animate-spin" /> : i + 1}
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-medium text-ink">{s.label}</span>
              <span className="block text-xs text-ink-subtle">{s.detail}</span>
            </span>
          </li>
        ))}
      </ol>
      {queries.length > 0 && (
        <details className="border-t border-line px-5 py-3 text-sm text-ink-muted">
          <summary className="cursor-pointer text-ink-subtle">Generated queries</summary>
          <ol className="mt-2 list-decimal space-y-0.5 pl-5">
            {queries.map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ol>
        </details>
      )}
    </Card>
  );
}
