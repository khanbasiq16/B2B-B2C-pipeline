"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Download, Loader2, RotateCcw, Square, X } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { CopyTextButton } from "@/components/ui/CopyTextButton";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import type { ModelPull, ModelPullState } from "@/types";

const ACTIVE: ModelPullState[] = ["QUEUED", "RUNNING", "RETRYING"];

const STATE_TONE: Record<ModelPullState, "accent" | "warning" | "success" | "danger" | "neutral"> = {
  QUEUED: "neutral",
  RUNNING: "accent",
  RETRYING: "warning",
  COMPLETED: "success",
  FAILED: "danger",
  CANCELLED: "neutral",
};

const LEVEL_CLASS = { info: "text-ink-muted", success: "text-success", warning: "text-warning", error: "text-danger" } as const;

export function bytes(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(0, Math.round(n / 1024))} KB`;
}

function duration(s: number | null): string {
  if (s == null) return "—";
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

function time(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function pullLogText(p: ModelPull): string {
  const head = `${p.model} — ${p.state}${p.percent != null ? ` ${p.percent}%` : ""} — ${bytes(p.completedBytes)} of ${bytes(p.totalBytes)}${p.error ? ` — ${p.error}` : ""}`;
  return [head, ...p.logs.map((l) => `${l.at}  ${l.level.toUpperCase().padEnd(7)} ${l.message}`)].join("\n");
}

/**
 * Model downloads running on the server: progress (overall and per layer), speed, ETA,
 * automatic retries after network errors, and the download log with Copy. Polls while
 * anything is downloading; a finished download refreshes the installed-models list.
 */
export function ModelDownloads({ refreshKey, onInstalled }: { refreshKey: number; onInstalled: () => void }) {
  const toast = useToast();
  const [pulls, setPulls] = useState<ModelPull[]>([]);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const seen = useRef<Record<string, ModelPullState>>({});

  const load = useCallback(async () => {
    try {
      const r = await apiFetch<{ pulls: ModelPull[] }>("/api/local/pulls");
      setPulls(r.pulls);
      for (const p of r.pulls) {
        const before = seen.current[p.id];
        if (before && ACTIVE.includes(before) && p.state === "COMPLETED") {
          toast(`${p.model} installed`);
          onInstalled();
        } else if (before && ACTIVE.includes(before) && p.state === "FAILED") {
          toast(`${p.model}: download failed`, "error");
        }
        seen.current[p.id] = p.state;
      }
    } catch {
      /* the runtime card already shows connectivity problems */
    }
  }, [toast, onInstalled]);

  const anyActive = pulls.some((p) => ACTIVE.includes(p.state));
  useEffect(() => {
    load();
    const t = setInterval(load, anyActive ? 1_500 : 8_000);
    return () => clearInterval(t);
  }, [load, anyActive, refreshKey]);

  async function act(p: ModelPull, action: "cancel" | "retry" | "dismiss") {
    setBusy(`${p.id}:${action}`);
    try {
      if (action === "dismiss") await apiFetch(`/api/local/pulls/${p.id}`, { method: "DELETE" });
      else await apiFetch(`/api/local/pulls/${p.id}/${action}`, { method: "POST" });
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : `Could not ${action}`, "error");
    } finally {
      setBusy(null);
    }
  }

  if (pulls.length === 0) return null;

  return (
    <section className="mt-6">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold tracking-tight text-ink">Downloads</h2>
        {anyActive && (
          <Badge tone="accent" dot pulse>
            IN PROGRESS
          </Badge>
        )}
        <span className="flex-1" />
        <span className="text-sm text-ink-subtle">Downloads keep running on the server if you close this page.</span>
      </div>

      <ul className="space-y-3">
        {pulls.map((p) => {
          const active = ACTIVE.includes(p.state);
          const expanded = open[p.id] ?? (active || p.state === "FAILED");
          const pct = p.percent ?? (p.state === "COMPLETED" ? 100 : null);
          return (
            <li key={p.id} className="rounded-xl border border-line bg-surface">
              <div className="flex flex-wrap items-center gap-3 px-4 py-3.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-raised text-ink-muted">
                  {active ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-md text-ink">{p.model}</p>
                  <p className="mt-0.5 truncate text-sm text-ink-subtle">{p.phase}</p>
                </div>
                <Badge tone={STATE_TONE[p.state]} dot={active}>
                  {p.state === "RETRYING" ? `RETRYING ${p.attempt + 1}/${p.maxAttempts}` : p.state}
                </Badge>
                {active && (
                  <Button size="sm" onClick={() => act(p, "cancel")} disabled={busy !== null}>
                    <Square size={11} /> Cancel
                  </Button>
                )}
                {(p.state === "FAILED" || p.state === "CANCELLED") && (
                  <Button size="sm" onClick={() => act(p, "retry")} disabled={busy !== null}>
                    <RotateCcw size={11} /> Retry
                  </Button>
                )}
                {!active && (
                  <Button size="sm" variant="ghost" onClick={() => act(p, "dismiss")} disabled={busy !== null} aria-label={`Remove ${p.model} from the list`}>
                    <X size={12} />
                  </Button>
                )}
              </div>

              <div className="px-4 pb-3">
                <div className="h-2 w-full overflow-hidden rounded-full bg-surface-hover">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${p.state === "FAILED" ? "bg-danger" : p.state === "RETRYING" ? "bg-warning" : p.state === "COMPLETED" ? "bg-success" : "bg-accent"} ${pct === null && active ? "animate-pulse" : ""}`}
                    style={{ width: pct !== null ? `${pct}%` : active ? "100%" : "0%" }}
                  />
                </div>
                <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-5">
                  <Stat label="Progress" value={pct !== null ? `${pct}%` : active ? "starting…" : "—"} />
                  <Stat label="Downloaded" value={`${bytes(p.completedBytes)} / ${bytes(p.totalBytes)}`} />
                  <Stat label="Speed" value={active && p.bytesPerSecond ? `${bytes(p.bytesPerSecond)}/s` : "—"} />
                  <Stat label="Time left" value={active ? duration(p.etaSeconds) : "—"} />
                  <Stat label="Attempt" value={`${Math.max(1, p.attempt > p.maxAttempts ? p.maxAttempts : p.attempt)} of ${p.maxAttempts}`} />
                </dl>
                {p.error && p.state !== "COMPLETED" && (
                  <p className={`mt-2 text-sm ${p.state === "FAILED" ? "text-danger" : "text-warning"}`}>
                    {p.state === "RETRYING" ? "Last error: " : ""}
                    {p.error}
                  </p>
                )}
              </div>

              <div className="border-t border-line">
                <div className="flex flex-wrap items-center gap-2 px-4 py-2">
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink"
                    onClick={() => setOpen((o) => ({ ...o, [p.id]: !expanded }))}
                  >
                    {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    Download log ({p.logs.length}) · {p.layers.length} layer{p.layers.length === 1 ? "" : "s"}
                  </button>
                  <span className="flex-1" />
                  <CopyTextButton getText={() => pullLogText(p)} disabled={p.logs.length === 0} />
                </div>
                {expanded && (
                  <div className="space-y-3 px-4 pb-4">
                    {p.layers.length > 0 && (
                      <ul className="space-y-1">
                        {p.layers.map((l) => {
                          const lp = l.totalBytes ? Math.floor((Math.min(l.completedBytes, l.totalBytes) / l.totalBytes) * 100) : 0;
                          return (
                            <li key={l.digest} className="flex items-center gap-3 font-mono text-xs text-ink-subtle">
                              <span className="w-28 shrink-0 truncate">{l.digest.replace("sha256:", "").slice(0, 12)}</span>
                              <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-hover">
                                <span className="block h-full bg-accent/70" style={{ width: `${lp}%` }} />
                              </span>
                              <span className="w-40 shrink-0 text-right tabular-nums">
                                {bytes(l.completedBytes)} / {bytes(l.totalBytes)}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    <div className="scroll-thin max-h-60 overflow-y-auto rounded-lg border border-line bg-surface-raised px-3 py-2 font-mono text-xs leading-relaxed" role="log">
                      {p.logs.length === 0 ? (
                        <p className="text-ink-subtle">Waiting for the runtime…</p>
                      ) : (
                        p.logs.map((l, i) => (
                          <div key={i} className="flex gap-3 whitespace-pre-wrap break-words">
                            <span className="shrink-0 tabular-nums text-ink-subtle">{time(l.at)}</span>
                            <span className={`min-w-0 flex-1 ${LEVEL_CLASS[l.level]}`}>{l.message}</span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-2xs font-medium uppercase tracking-wider text-ink-subtle">{label}</dt>
      <dd className="truncate tabular-nums text-ink">{value}</dd>
    </div>
  );
}
