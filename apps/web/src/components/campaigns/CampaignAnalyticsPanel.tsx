"use client";

import { useEffect, useMemo, useState } from "react";
import { Activity, BarChart3, Loader2, Mail, RotateCcw, Target, TrendingUp } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Field, Select } from "@/components/ui/Field";
import { apiFetch } from "@/lib/api";
import { cn } from "@/lib/cn";
import type { Campaign, CampaignAnalytics } from "@/types";

const STATUS_OPTIONS = [
  { value: "", label: "All statuses" },
  { value: "SCRAPING", label: "Scraping" },
  { value: "QUALIFYING", label: "Qualifying" },
  { value: "GENERATING_EMAILS", label: "Generating emails" },
  { value: "SENDING", label: "Sending" },
  { value: "COMPLETED", label: "Completed" },
  { value: "COMPLETED_WITH_WARNINGS", label: "Completed with warnings" },
  { value: "FAILED", label: "Failed" },
];

const RANGE_OPTIONS = [
  { value: "today", label: "Today" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "month", label: "This month" },
];

function fmt(n: number) {
  return new Intl.NumberFormat().format(n);
}

export function CampaignAnalyticsPanel({ campaigns }: { campaigns: Campaign[] | null }) {
  const [range, setRange] = useState("30d");
  const [status, setStatus] = useState("");
  const [campaignId, setCampaignId] = useState("");
  const [analytics, setAnalytics] = useState<CampaignAnalytics | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let alive = true;
    const qs = new URLSearchParams({ range });
    if (status) qs.set("status", status);
    if (campaignId) qs.set("campaignId", campaignId);
    setLoading(true);
    apiFetch<CampaignAnalytics>(`/api/campaigns/analytics?${qs.toString()}`)
      .then((data) => {
        if (alive) setAnalytics(data);
      })
      .catch(() => {
        if (alive) setAnalytics(null);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [range, status, campaignId]);

  const maxEmails = useMemo(
    () => Math.max(1, ...(analytics?.timeline ?? []).map((point) => point.emailsSent)),
    [analytics]
  );
  const maxLeads = useMemo(
    () => Math.max(1, ...(analytics?.performance ?? []).map((row) => row.leadsFound)),
    [analytics]
  );

  const kpis = analytics?.kpis;

  return (
    <section className="mb-6 rounded-xl border border-line bg-surface">
      <div className="flex flex-col gap-3 border-b border-line p-5 lg:flex-row lg:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
            <BarChart3 size={18} />
          </span>
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-ink">Campaign analytics</h2>
            <p className="truncate text-sm text-ink-muted">Run performance, delivery volume, and campaign outcomes.</p>
          </div>
          {loading && <Loader2 size={14} className="animate-spin text-ink-muted" />}
        </div>
        <div className="grid gap-2 sm:grid-cols-3 lg:w-[620px]">
          <Field label="Range" htmlFor="analytics-range">
            <Select id="analytics-range" value={range} onChange={(e) => setRange(e.target.value)}>
              {RANGE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Campaign" htmlFor="analytics-campaign">
            <Select id="analytics-campaign" value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
              <option value="">All campaigns</option>
              {(campaigns ?? []).map((campaign) => (
                <option key={campaign.id} value={campaign.id}>
                  {campaign.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Status" htmlFor="analytics-status">
            <Select id="analytics-status" value={status} onChange={(e) => setStatus(e.target.value)}>
              {STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </div>

      <div className="grid gap-px bg-line md:grid-cols-4">
        {[
          { label: "Runs", value: kpis?.totalCampaignRuns ?? 0, icon: RotateCcw, tone: "text-accent" },
          { label: "Leads found", value: kpis?.totalLeadsFound ?? 0, icon: Target, tone: "text-success" },
          { label: "Emails sent", value: kpis?.totalEmailsSent ?? 0, icon: Mail, tone: "text-[#54bfc0]" },
          { label: "Success rate", value: `${kpis?.successRate ?? 0}%`, icon: TrendingUp, tone: "text-warning" },
        ].map((item) => (
          <div key={item.label} className="bg-surface p-4">
            <div className="flex items-center gap-2 text-sm text-ink-muted">
              <item.icon size={14} className={item.tone} />
              {item.label}
            </div>
            <p className="mt-2 tabular text-2xl font-semibold text-ink">
              {typeof item.value === "number" ? fmt(item.value) : item.value}
            </p>
          </div>
        ))}
      </div>

      <div className="grid gap-5 p-5 xl:grid-cols-[1fr_420px]">
        <div>
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-ink">Email volume by run date</h3>
            <Badge tone="neutral">{analytics?.timeline.length ?? 0} days</Badge>
          </div>
          <div className="flex h-48 items-end gap-2 rounded-lg border border-line bg-surface-raised p-3">
            {(analytics?.timeline ?? []).length === 0 ? (
              <div className="flex h-full w-full items-center justify-center text-sm text-ink-muted">No run data yet.</div>
            ) : (
              analytics!.timeline.map((point) => (
                <div key={point.date} className="flex min-w-0 flex-1 flex-col items-center gap-2">
                  <div className="flex h-36 w-full items-end">
                    <div
                      className="w-full rounded-t bg-accent"
                      style={{ height: `${Math.max(6, (point.emailsSent / maxEmails) * 100)}%` }}
                      title={`${point.date}: ${point.emailsSent} emails`}
                    />
                  </div>
                  <span className="w-full truncate text-center text-2xs text-ink-subtle">{point.date.slice(5)}</span>
                </div>
              ))
            )}
          </div>
        </div>

        <div>
          <div className="mb-3 flex items-center gap-2">
            <Activity size={14} className="text-accent" />
            <h3 className="text-sm font-semibold text-ink">Campaign performance</h3>
          </div>
          <div className="space-y-3">
            {(analytics?.performance ?? []).length === 0 ? (
              <div className="rounded-lg border border-line bg-surface-raised p-4 text-sm text-ink-muted">No campaign runs match these filters.</div>
            ) : (
              analytics!.performance.map((row) => (
                <div key={row.campaignId} className="rounded-lg border border-line bg-surface-raised p-3">
                  <div className="flex items-center justify-between gap-3">
                    <p className="min-w-0 truncate text-sm font-medium text-ink">{row.campaignName}</p>
                    <span className="tabular text-xs text-ink-muted">{row.successRate}%</span>
                  </div>
                  <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-hover">
                    <div className={cn("h-full rounded-full bg-success")} style={{ width: `${Math.max(3, (row.leadsFound / maxLeads) * 100)}%` }} />
                  </div>
                  <p className="mt-2 text-xs text-ink-subtle">
                    {fmt(row.leadsFound)} leads - {fmt(row.emailsSent)} sent - {fmt(row.failed)} failed - {fmt(row.runs)} runs
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
