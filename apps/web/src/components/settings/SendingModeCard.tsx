"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { FlaskConical, Loader2, Send } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import { formatDateTime } from "@/lib/format";

interface SendingMode {
  testMode: boolean;
  source: "dashboard" | "env";
  envDefault: boolean;
  updatedBy: string | null;
  updatedAt: string | null;
  liveCampaigns: { id: string; name: string; status: string }[];
  confirmPhrase: string;
}

/**
 * Server-wide TEST_MODE switch. ON: every send is simulated, whatever the
 * campaign says. OFF: campaigns switched to LIVE send for real — needs the
 * typed confirmation.
 */
export function SendingModeCard() {
  const toast = useToast();
  const [mode, setMode] = useState<SendingMode | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    apiFetch<SendingMode>("/api/settings/sending-mode")
      .then(setMode)
      .catch((err) => toast(err instanceof ApiError ? err.message : "Failed to load sending mode", "error"));
  }, [toast]);

  useEffect(() => {
    load();
  }, [load]);

  async function save(testMode: boolean) {
    setSaving(true);
    try {
      const next = await apiFetch<SendingMode>("/api/settings/sending-mode", {
        method: "PUT",
        body: JSON.stringify(testMode ? { testMode } : { testMode, confirm: phrase }),
      });
      setMode(next);
      setConfirming(false);
      setPhrase("");
      toast(testMode ? "TEST_MODE is on — no real emails will be sent" : "TEST_MODE is off — LIVE campaigns now send real emails");
      // The page-wide banner reads /health on load.
      setTimeout(() => window.location.reload(), 600);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to change sending mode", "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-xl border border-line bg-surface">
      <div className="flex flex-wrap items-center gap-2 px-5 py-4">
        <h2 className="text-lg font-semibold tracking-tight text-ink">Email sending mode</h2>
        {mode && (
          <Badge tone={mode.testMode ? "warning" : "danger"} dot>
            {mode.testMode ? "TEST_MODE on — no real emails" : "LIVE — real emails can be sent"}
          </Badge>
        )}
      </div>
      <div className="border-t border-line p-5">
        {!mode ? (
          <Skeleton className="h-16" />
        ) : (
          <div className="flex flex-wrap items-start gap-4">
            <div className="min-w-0 flex-1 space-y-1 text-md text-ink-muted">
              <p>
                {mode.testMode
                  ? "Every send is simulated (recorded as TEST_SEND), whatever each campaign is set to."
                  : "Campaigns switched to LIVE deliver real emails. Campaigns in TEST mode still only simulate."}
              </p>
              <p className="text-sm text-ink-subtle">
                {mode.source === "dashboard"
                  ? `Set here by ${mode.updatedBy ?? "unknown"} on ${formatDateTime(mode.updatedAt)}.`
                  : `Not set here yet — using the server default (TEST_MODE=${mode.envDefault} in .env).`}
              </p>
            </div>
            {mode.testMode ? (
              <Button variant="danger" onClick={() => setConfirming(true)} disabled={saving}>
                <Send size={13} /> Turn TEST_MODE off
              </Button>
            ) : (
              <Button variant="primary" onClick={() => save(true)} disabled={saving}>
                {saving ? <Loader2 size={13} className="animate-spin" /> : <FlaskConical size={13} />} Turn TEST_MODE on
              </Button>
            )}
          </div>
        )}
      </div>

      <Modal
        open={confirming}
        onOpenChange={(o) => !o && (setConfirming(false), setPhrase(""))}
        title="Turn TEST_MODE off?"
        description="Real emails will be delivered by every campaign that is in LIVE mode."
        footer={
          <>
            <span className="flex-1" />
            <Button onClick={() => setConfirming(false)} disabled={saving}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => save(false)} disabled={saving || phrase !== mode?.confirmPhrase}>
              {saving && <Loader2 size={12} className="animate-spin" />} Turn off TEST_MODE
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-md text-ink-muted">
          {mode && mode.liveCampaigns.length > 0 ? (
            <div className="rounded-lg border border-danger-border bg-danger-soft p-3">
              <p className="font-medium text-ink">These campaigns are already LIVE and will send real emails immediately:</p>
              <ul className="mt-1 list-disc pl-5">
                {mode.liveCampaigns.map((c) => (
                  <li key={c.id}>
                    <Link href={`/campaigns/${c.id}`} className="text-accent hover:underline">
                      {c.name}
                    </Link>{" "}
                    <span className="text-sm">({c.status})</span>
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-sm">Open a campaign and use “Switch to test” first if it should not send yet.</p>
            </div>
          ) : (
            <p>No campaign is in LIVE mode right now; campaigns stay simulated until you enable LIVE on each one.</p>
          )}
          <Field label={`Type ${mode?.confirmPhrase ?? "SEND REAL EMAILS"} to confirm`} htmlFor="tm-confirm">
            <Input id="tm-confirm" value={phrase} onChange={(e) => setPhrase(e.target.value)} autoComplete="off" />
          </Field>
        </div>
      </Modal>
    </section>
  );
}
