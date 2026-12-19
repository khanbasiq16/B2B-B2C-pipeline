"use client";

import { useState } from "react";
import { Pause, Play, RotateCcw, Square, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import type { DiscoveryJob } from "@/types";

const TERMINAL = ["COMPLETED", "COMPLETED_WITH_WARNINGS", "FAILED", "CANCELLED"];

/** Pause / resume / cancel / retry failed / delete for one job. */
export function JobActions({ job, onChanged, onDeleted }: { job: DiscoveryJob; onChanged: () => void; onDeleted?: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<"cancel" | "delete" | null>(null);

  async function act(action: "pause" | "resume" | "cancel" | "retry" | "delete") {
    setBusy(true);
    try {
      if (action === "delete") {
        await apiFetch(`/api/lead-database/jobs/${job.id}`, { method: "DELETE" });
        toast("Job deleted — its leads stay in the Leads Database");
        onDeleted?.();
      } else {
        const r = await apiFetch<{ result?: { retriedCrawls?: number } }>(`/api/lead-database/jobs/${job.id}/${action}`, { method: "POST", body: "{}" });
        toast(action === "retry" ? `Retrying ${r.result?.retriedCrawls ?? 0} failed website(s) and failed sources` : `Job ${action}d`);
      }
      setConfirm(null);
      onChanged();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : `Could not ${action} the job`, "error");
    } finally {
      setBusy(false);
    }
  }

  const running = job.status === "RUNNING" || job.status === "QUEUED";
  return (
    <div className="flex flex-wrap gap-1">
      {running && (
        <Button size="sm" variant="ghost" onClick={() => act("pause")} disabled={busy}>
          <Pause size={12} /> Pause
        </Button>
      )}
      {job.status === "PAUSED" && (
        <Button size="sm" variant="ghost" onClick={() => act("resume")} disabled={busy}>
          <Play size={12} /> Resume
        </Button>
      )}
      {!TERMINAL.includes(job.status) && (
        <Button size="sm" variant="danger-ghost" onClick={() => setConfirm("cancel")} disabled={busy}>
          <Square size={12} /> Cancel
        </Button>
      )}
      {(TERMINAL.includes(job.status) || job.status === "PAUSED") && job.status !== "CANCELLED" && (
        <Button size="sm" variant="ghost" onClick={() => act("retry")} disabled={busy}>
          <RotateCcw size={12} /> Retry failed
        </Button>
      )}
      {(TERMINAL.includes(job.status) || job.status === "PAUSED") && (
        <Button size="sm" variant="danger-ghost" onClick={() => setConfirm("delete")} disabled={busy}>
          <Trash2 size={12} /> Delete
        </Button>
      )}
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm === "delete" ? "Delete job?" : "Cancel job?"}
        message={
          confirm === "delete"
            ? "The job and its source history are deleted. Leads already in the Leads Database are kept."
            : "Sources stop and queued crawls are dropped. Leads found so far are kept."
        }
        confirmLabel={confirm === "delete" ? "Delete" : "Cancel job"}
        destructive
        loading={busy}
        onConfirm={() => act(confirm!)}
      />
    </div>
  );
}
