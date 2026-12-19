"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "@/lib/api";
import { isCampaignActive } from "@/lib/leadStatus";
import type { Campaign, LiveLogsResponse } from "@/types";
import type { CampaignActivity } from "./CampaignCard";

const POLL_MS = 4000;

/**
 * Campaign list plus, for any campaign that is actually running, the lead it is
 * working on right now. Live-logs are only fetched for active campaigns so an
 * archive of completed campaigns costs one request.
 */
export function useCampaigns() {
  const [campaigns, setCampaigns] = useState<Campaign[] | null>(null);
  const [activity, setActivity] = useState<Record<string, CampaignActivity>>({});
  const [error, setError] = useState<string | null>(null);
  const activeIds = useRef<string[]>([]);

  const load = useCallback(async (opts: { silent?: boolean } = {}) => {
    try {
      const data = await apiFetch<{ campaigns: Campaign[] }>("/api/campaigns");
      setCampaigns(data.campaigns);
      setError(null);
      activeIds.current = data.campaigns.filter((c) => isCampaignActive(c.status)).map((c) => c.id);
    } catch (err) {
      if (!opts.silent) setError(err instanceof ApiError ? err.message : "Failed to load campaigns");
    }
  }, []);

  const loadActivity = useCallback(async () => {
    const ids = activeIds.current;
    if (ids.length === 0) {
      setActivity((current) => (Object.keys(current).length ? {} : current));
      return;
    }
    const entries = await Promise.all(
      ids.map(async (id) => {
        try {
          const logs = await apiFetch<LiveLogsResponse>(`/api/campaigns/${id}/live-logs`);
          // leadLogs come back newest-first; the first lead with any recorded
          // event is what the pipeline most recently touched.
          const current = logs.leadLogs.find((log) => log.events.length > 0);
          if (!current) return null;
          const last = current.events[current.events.length - 1];
          return [
            id,
            { companyName: current.lead.companyName, message: last?.message ?? last?.status ?? "Processing" },
          ] as const;
        } catch {
          return null;
        }
      })
    );
    setActivity(Object.fromEntries(entries.filter(Boolean) as [string, CampaignActivity][]));
  }, []);

  useEffect(() => {
    load();
    loadActivity();
    const id = setInterval(() => {
      load({ silent: true });
      loadActivity();
    }, POLL_MS);
    return () => clearInterval(id);
  }, [load, loadActivity]);

  return { campaigns, activity, error, reload: load };
}
