"use client";

import { useEffect, useState } from "react";
import { Activity } from "lucide-react";
import { LiveActivityPanel } from "@/components/activity/LiveActivityPanel";
import { DashboardShell } from "@/components/layout/DashboardShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState } from "@/components/ui/EmptyState";
import { Select } from "@/components/ui/Field";
import { apiFetch, ApiError } from "@/lib/api";
import { isCampaignActive } from "@/lib/leadStatus";
import { useAuthGuard } from "@/lib/useAuthGuard";
import type { Campaign, LiveLogsResponse } from "@/types";

const POLL_MS = 3000;

export default function LiveActivityPage() {
  const ready = useAuthGuard();
  if (!ready) return null;

  return (
    <DashboardShell breadcrumbs={[{ label: "Live Activity" }]}>
      <LiveActivityContent />
    </DashboardShell>
  );
}

function LiveActivityContent() {
  const [campaigns, setCampaigns] = useState<Campaign[] | null>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [logs, setLogs] = useState<LiveLogsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Load the campaign list once, defaulting to whichever is actually running.
  useEffect(() => {
    apiFetch<{ campaigns: Campaign[] }>("/api/campaigns")
      .then((data) => {
        setCampaigns(data.campaigns);
        setSelectedId((current) => {
          if (current) return current;
          const active = data.campaigns.find((c) => isCampaignActive(c.status));
          return active?.id ?? data.campaigns[0]?.id ?? "";
        });
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Failed to load campaigns"));
  }, []);

  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    setLogs(null);

    const load = () =>
      apiFetch<LiveLogsResponse>(`/api/campaigns/${selectedId}/live-logs`)
        .then((data) => !cancelled && setLogs(data))
        .catch((err) => !cancelled && setError(err instanceof ApiError ? err.message : "Failed to load activity"));

    load();
    const id = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [selectedId]);

  const selected = campaigns?.find((c) => c.id === selectedId) ?? null;

  return (
    <>
      <PageHeader
        title="Live Activity"
        subtitle="Follow each lead through scraping, qualification, email generation and delivery."
        actions={
          campaigns && campaigns.length > 0 ? (
            <Select
              value={selectedId}
              onChange={(e) => setSelectedId(e.target.value)}
              aria-label="Campaign"
              className="h-10 min-w-[220px]"
            >
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {isCampaignActive(c.status) ? " · live" : ""}
                </option>
              ))}
            </Select>
          ) : undefined
        }
      />

      {error && <ErrorState message={error} className="mb-4" />}

      {campaigns !== null && campaigns.length === 0 ? (
        <div className="rounded-xl border border-line bg-surface">
          <EmptyState
            icon={<Activity size={18} />}
            title="No campaigns yet"
            message="Create and start a campaign to watch its pipeline run here in real time."
          />
        </div>
      ) : (
        <LiveActivityPanel
          logs={logs}
          live={selected ? isCampaignActive(selected.status) : false}
          title={selected ? selected.name : "Live Activity"}
        />
      )}
    </>
  );
}
