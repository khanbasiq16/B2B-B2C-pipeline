"use client";

import { useEffect, useState } from "react";
import { FlaskConical, Loader2, Send } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { Campaign } from "@/types";

const PHRASE = "SEND REAL EMAILS";

/** Server-wide TEST_MODE from /health (null while loading). */
export function useServerTestMode(): boolean | null {
  const [testMode, setTestMode] = useState<boolean | null>(null);
  useEffect(() => {
    apiFetch<{ testMode: boolean }>("/health")
      .then((h) => setTestMode(Boolean(h.testMode)))
      .catch(() => setTestMode(null));
  }, []);
  return testMode;
}

/**
 * Shows whether this campaign's emails are really sent. Effective mode is
 * TEST when either the server's TEST_MODE or the campaign's own flag is on.
 */
export function SendModeControl({ campaign, onChanged }: { campaign: Campaign; onChanged: () => void }) {
  const toast = useToast();
  const serverTest = useServerTestMode();
  const [open, setOpen] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [saving, setSaving] = useState(false);
  const effectiveTest = campaign.testMode || serverTest !== false;

  async function enableLive() {
    setSaving(true);
    try {
      await apiFetch(`/api/campaigns/${campaign.id}/live-mode`, { method: "POST", body: JSON.stringify({ confirm: phrase }) });
      toast(serverTest ? "Campaign set to LIVE, but the server's TEST_MODE still blocks real sends" : "LIVE sending enabled for this campaign");
      setOpen(false);
      setPhrase("");
      onChanged();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to enable live sending", "error");
    } finally {
      setSaving(false);
    }
  }

  async function backToTest() {
    setSaving(true);
    try {
      await apiFetch(`/api/campaigns/${campaign.id}/test-mode`, { method: "POST", body: "{}" });
      toast("Campaign switched to TEST mode");
      onChanged();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to switch to test mode", "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-raised px-2.5 py-1">
        {effectiveTest ? <FlaskConical size={12} className="text-warning" /> : <Send size={12} className="text-danger" />}
        Sending:
        <Badge tone={effectiveTest ? "warning" : "danger"}>{effectiveTest ? "TEST" : "LIVE"}</Badge>
        {campaign.testMode ? (
          <button className="font-medium text-accent hover:underline" onClick={() => setOpen(true)} disabled={saving}>
            Enable live…
          </button>
        ) : (
          <button className="font-medium text-accent hover:underline" onClick={backToTest} disabled={saving}>
            Switch to test
          </button>
        )}
        {!campaign.testMode && serverTest && <span className="text-ink-subtle">(server TEST_MODE on)</span>}
      </span>

      <Modal
        open={open}
        onOpenChange={setOpen}
        title="Enable LIVE sending?"
        description="Real emails will go to the businesses in this campaign."
        footer={
          <>
            <span className="flex-1" />
            <Button onClick={() => setOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button variant="danger" onClick={enableLive} disabled={saving || phrase !== PHRASE}>
              {saving && <Loader2 size={12} className="animate-spin" />}
              Enable LIVE
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-md text-ink-muted">
          <p>
            This campaign currently simulates every send. After enabling LIVE, queued and future emails are delivered for real
            {serverTest ? " — once the server's TEST_MODE is also turned off (it is on now)." : "."}
          </p>
          {campaign.liveEnabledAt && (
            <p className="text-sm">
              Previously enabled by {campaign.liveEnabledBy ?? "unknown"} on {formatDateTime(campaign.liveEnabledAt)}.
            </p>
          )}
          <Field label={`Type ${PHRASE} to confirm`} htmlFor="live-confirm">
            <Input id="live-confirm" value={phrase} onChange={(e) => setPhrase(e.target.value)} autoComplete="off" />
          </Field>
        </div>
      </Modal>
    </>
  );
}
