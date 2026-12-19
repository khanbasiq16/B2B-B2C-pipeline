"use client";

import { useCallback, useEffect, useState } from "react";
import { Megaphone, MousePointerClick, Search } from "lucide-react";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/Card";
import { ErrorState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { apiFetch, ApiError } from "@/lib/api";
import { formatDate, formatTime } from "@/lib/format";
import type { DiscoveryAdvertiser, DiscoveryCapture, DiscoverySummary } from "@/types";

const EVIDENCE_TONE: Record<string, BadgeTone> = {
  VERIFIED: "success",
  UNVERIFIED: "warning",
  UNKNOWN: "warning",
  NOT_FOUND: "neutral",
  INACCESSIBLE: "danger",
};

function Stat({ label, value, hint }: { label: string; value: number | string; hint?: string }) {
  return (
    <div className="rounded-lg border border-line px-4 py-3">
      <p className="text-sm text-ink-subtle">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums text-ink">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-ink-subtle">{hint}</p>}
    </div>
  );
}

export function DiscoveryPanel({ campaignId, live }: { campaignId: string; live: boolean }) {
  const [summary, setSummary] = useState<DiscoverySummary | null>(null);
  const [captures, setCaptures] = useState<DiscoveryCapture[]>([]);
  const [ads, setAds] = useState<DiscoveryAdvertiser[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, c, a] = await Promise.all([
        apiFetch<DiscoverySummary>(`/api/discovery/campaigns/${campaignId}/summary`),
        apiFetch<{ captures: DiscoveryCapture[] }>(`/api/discovery/captures?campaignId=${encodeURIComponent(campaignId)}`),
        apiFetch<{ advertisers: DiscoveryAdvertiser[] }>(`/api/discovery/campaigns/${campaignId}/advertisers`),
      ]);
      setSummary(s);
      setCaptures(c.captures);
      setAds(a.advertisers);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load discovery data");
    }
  }, [campaignId]);

  useEffect(() => {
    load();
    // Captures arrive from the extension at any time while the campaign is open.
    const open = live || summary?.status === "DRAFT" || summary?.status === "PAUSED";
    const t = setInterval(load, open ? 5000 : 30000);
    return () => clearInterval(t);
  }, [load, live, summary?.status]);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!summary) {
    return (
      <div className="grid gap-3 sm:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-20" />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {summary.status === "DRAFT" && (
        <Card>
          <CardBody className="flex gap-3">
            <MousePointerClick size={18} className="mt-0.5 shrink-0 text-accent" />
            <div className="space-y-1 text-md text-ink-muted">
              <p className="font-medium text-ink">Capture Google searches for this campaign</p>
              <p>
                In Chrome, search Google (e.g. &ldquo;roofing contractor Dallas TX&rdquo;), open the <b>Lead Discovery</b> extension,
                choose this campaign and click <b>Capture this Google page</b>. Repeat for more queries and result pages, then
                press <b>Start</b> here. Websites are crawled as soon as they are captured.
              </p>
            </div>
          </CardBody>
        </Card>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Pages captured" value={summary.captures} hint={`${summary.organic} organic · ${summary.sponsored} sponsored results`} />
        <Stat label="Leads" value={`${summary.leads} / ${summary.targetLeadCount}`} hint={`${summary.merged} merged · ${summary.skipped} skipped`} />
        <Stat
          label="Websites crawled"
          value={summary.crawled}
          hint={`${summary.crawlPending} pending · ${summary.crawlFailed} failed`}
        />
        <Stat
          label="Verified Google advertisers"
          value={summary.verifiedAdvertisers}
          hint={`${summary.withEmail} with email · ${summary.withPhone} with phone`}
        />
      </div>

      <Card>
        <CardHeader>
          <Search size={15} className="text-ink-subtle" />
          <CardTitle>Captured searches</CardTitle>
        </CardHeader>
        {captures.length === 0 ? (
          <CardBody className="text-md text-ink-subtle">No pages captured yet.</CardBody>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-base">
              <thead className="text-sm text-ink-subtle">
                <tr className="border-b border-line">
                  <th className="px-5 py-2 font-medium">Query</th>
                  <th className="px-3 py-2 font-medium">Organic</th>
                  <th className="px-3 py-2 font-medium">Sponsored</th>
                  <th className="px-3 py-2 font-medium">New / merged / skipped</th>
                  <th className="px-5 py-2 font-medium">Captured</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {captures.map((c) => (
                  <tr key={c.id}>
                    <td className="px-5 py-2.5 text-ink">
                      {c.query ?? "—"}
                      {c.warning && <p className="text-sm text-warning">{c.warning}</p>}
                    </td>
                    <td className="px-3 py-2.5 tabular-nums">{c.organicCount}</td>
                    <td className="px-3 py-2.5 tabular-nums">{c.sponsoredCount}</td>
                    <td className="px-3 py-2.5 tabular-nums">
                      {c.leadsCreated} / {c.leadsMerged} / {c.skippedCount}
                    </td>
                    <td className="px-5 py-2.5 text-ink-subtle">
                      {formatDate(c.capturedAt)} {formatTime(c.capturedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <CardHeader>
          <Megaphone size={15} className="text-ink-subtle" />
          <CardTitle>Google Sponsored ads observed</CardTitle>
          <span className="text-sm text-ink-subtle">
            Seen on a captured page at the time shown — not proof the ad is running now.
          </span>
        </CardHeader>
        {ads.length === 0 ? (
          <CardBody className="text-md text-ink-subtle">No sponsored results on the captured pages yet.</CardBody>
        ) : (
          <ul className="divide-y divide-line">
            {ads.map((a) => (
              <li key={a.id} className="space-y-1 px-5 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={EVIDENCE_TONE[a.status] ?? "neutral"}>{a.status}</Badge>
                  <span className="font-medium text-ink">{a.advertiserName ?? a.companyName ?? a.domain ?? "Unknown advertiser"}</span>
                  {a.domain && <span className="text-sm text-ink-subtle">{a.domain}</span>}
                </div>
                {a.adHeadline && <p className="text-md text-ink">{a.adHeadline}</p>}
                {a.adDescription && <p className="text-sm text-ink-muted">{a.adDescription}</p>}
                <p className="text-xs text-ink-subtle">
                  Query &ldquo;{a.sourceQuery ?? "—"}&rdquo; · {formatDate(a.observedAt)} {formatTime(a.observedAt)} ·{" "}
                  {a.verificationMethod}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
