"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Card, CardHeader, CardTitle } from "@/components/ui/Card";
import { apiFetch } from "@/lib/api";

export interface JobEvent {
  id: number;
  level: "info" | "success" | "warning" | "error";
  type: string;
  message: string;
  createdAt: string;
}

const LEVEL_CLASS: Record<JobEvent["level"], string> = {
  info: "text-ink-muted",
  success: "text-success",
  warning: "text-warning",
  error: "text-danger",
};

const TYPE_LABEL: Record<string, string> = {
  job: "JOB",
  plan: "PLAN",
  relevance: "SCORE",
  source: "SOURCE",
  search: "SEARCH",
  lead: "LEAD",
  crawl: "CRAWL",
  retry: "RETRY",
};

const MAX_LINES = 1000;
const ACTIVE = ["PENDING", "QUEUED", "RUNNING", "PAUSED"];

function time(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/**
 * Live log of a discovery job: polls the events endpoint with the last id seen
 * (every 2s while the job is active, every 10s afterwards in case it is retried)
 * and follows the newest line unless the user has scrolled up.
 */
export function LiveLog({ jobId, jobStatus }: { jobId: string; jobStatus: string }) {
  const [events, setEvents] = useState<JobEvent[]>([]);
  const [error, setError] = useState(false);
  const [follow, setFollow] = useState(true);
  const lastId = useRef<number | null>(null);
  const busy = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const active = ACTIVE.includes(jobStatus);

  const poll = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const qs = lastId.current === null ? "limit=300" : `after=${lastId.current}&limit=500`;
      const r = await apiFetch<{ events: JobEvent[]; lastId: number }>(`/api/lead-database/jobs/${jobId}/events?${qs}`);
      lastId.current = r.lastId;
      if (r.events.length) setEvents((prev) => [...prev, ...r.events].slice(-MAX_LINES));
      setError(false);
    } catch {
      setError(true);
    } finally {
      busy.current = false;
    }
  }, [jobId]);

  useEffect(() => {
    poll();
    const t = setInterval(poll, active ? 2_000 : 10_000);
    return () => clearInterval(t);
  }, [poll, active]);

  useEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [events, follow]);

  const onScroll = () => {
    const el = box.current;
    if (!el) return;
    setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 24);
  };

  return (
    <Card className="mt-5">
      <CardHeader>
        <CardTitle>
          <span className="inline-flex items-center gap-2">
            {active && <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-success" aria-hidden />}
            Live log
          </span>
        </CardTitle>
        <span className="text-sm text-ink-subtle">
          {error ? "Reconnecting…" : active ? "Updating every 2 seconds" : "Job is not running"}
          {!follow && (
            <button type="button" className="ml-3 text-accent hover:underline" onClick={() => setFollow(true)}>
              Jump to latest
            </button>
          )}
        </span>
      </CardHeader>
      <div
        ref={box}
        onScroll={onScroll}
        className="scroll-thin h-80 overflow-y-auto border-t border-line bg-surface px-5 py-3 font-mono text-xs leading-relaxed"
        role="log"
        aria-live="polite"
      >
        {events.length === 0 ? (
          <p className="text-ink-subtle">{active ? "Waiting for the first event…" : "No log entries for this job (jobs created before the live log existed have none)."}</p>
        ) : (
          events.map((e) => (
            <div key={e.id} className="flex gap-3 whitespace-pre-wrap break-words">
              <span className="shrink-0 tabular-nums text-ink-subtle">{time(e.createdAt)}</span>
              <span className="w-14 shrink-0 text-ink-subtle">{TYPE_LABEL[e.type] ?? e.type.toUpperCase()}</span>
              <span className={`min-w-0 flex-1 ${LEVEL_CLASS[e.level] ?? "text-ink-muted"}`}>{e.message}</span>
            </div>
          ))
        )}
      </div>
    </Card>
  );
}
