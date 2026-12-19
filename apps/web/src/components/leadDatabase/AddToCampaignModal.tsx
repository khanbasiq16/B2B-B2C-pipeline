"use client";

import { useEffect, useState } from "react";
import { Loader2, Plus } from "lucide-react";
import { NewCampaignModal } from "@/components/campaigns/NewCampaignModal";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ErrorState } from "@/components/ui/EmptyState";
import { Modal } from "@/components/ui/Modal";
import { apiFetch, ApiError } from "@/lib/api";
import type { AddToCampaignResult, Campaign } from "@/types";

const MANUAL = ["search_capture", "lead_database"];
const canTake = (c: Campaign) => c.status === "DRAFT" || c.status === "PAUSED" || (MANUAL.includes(c.discoveryMode) && c.status === "ENRICHING");

/**
 * Picks an existing campaign (or creates one with the existing campaign
 * form) and adds the selected Lead Database leads to it. Adding never sends:
 * the campaign's own Start, TEST/LIVE and suppression rules apply.
 */
export function AddToCampaignModal({
  open,
  onOpenChange,
  selection,
  onDone,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** Explicit ids, or a filter query string for "all matching". */
  selection: { ids: string[] } | { filter: Record<string, string>; count: number };
  onDone: (r: AddToCampaignResult) => void;
}) {
  const [campaigns, setCampaigns] = useState<Campaign[] | null>(null);
  const [campaignId, setCampaignId] = useState("");
  const [excludeDuplicates, setExcludeDuplicates] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AddToCampaignResult | null>(null);
  const [creating, setCreating] = useState(false);

  const load = () =>
    apiFetch<{ campaigns: Campaign[] }>("/api/campaigns")
      .then((d) => setCampaigns(d.campaigns))
      .catch((err) => setError(err instanceof ApiError ? err.message : "Failed to load campaigns"));

  useEffect(() => {
    if (!open) return;
    setResult(null);
    setError(null);
    load();
  }, [open]);

  const count = "ids" in selection ? selection.ids.length : selection.count;

  async function add() {
    if (!campaignId) return;
    setSaving(true);
    setError(null);
    try {
      const body = { campaignId, excludeDuplicates, ...("ids" in selection ? { ids: selection.ids } : { filter: selection.filter }) };
      const r = await apiFetch<AddToCampaignResult>("/api/lead-database/leads/add-to-campaign", { method: "POST", body: JSON.stringify(body) });
      setResult(r);
      onDone(r);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to add leads");
    } finally {
      setSaving(false);
    }
  }

  const eligible = (campaigns ?? []).filter(canTake);
  const other = (campaigns ?? []).filter((c) => !canTake(c));
  const reasons = result ? Object.entries(result.skipped.reduce<Record<string, number>>((acc, s) => ((acc[s.reason] = (acc[s.reason] ?? 0) + 1), acc), {})) : [];

  return (
    <>
      <Modal
        open={open && !creating}
        onOpenChange={onOpenChange}
        title={`Add ${count} lead${count === 1 ? "" : "s"} to a campaign`}
        description="Nothing is sent now. The campaign's Start, TEST/LIVE mode and suppression rules decide what happens next."
        footer={
          result ? (
            <>
              <span className="flex-1" />
              <Button variant="primary" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={() => setCreating(true)}>
                <Plus size={12} /> New campaign
              </Button>
              <span className="flex-1" />
              <Button onClick={() => onOpenChange(false)} disabled={saving}>
                Cancel
              </Button>
              <Button variant="primary" onClick={add} disabled={saving || !campaignId}>
                {saving && <Loader2 size={12} className="animate-spin" />} Add to campaign
              </Button>
            </>
          )
        }
      >
        {error && <ErrorState message={error} className="mb-3" />}
        {result ? (
          <div className="space-y-2 text-md">
            <p className="text-ink">
              <b>{result.added}</b> added · <b>{result.alreadyInCampaign}</b> already in the campaign · <b>{result.skipped.length}</b> skipped
            </p>
            {reasons.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink-muted">
                {reasons.map(([reason, n]) => (
                  <li key={reason}>
                    {n} × {reason}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {campaigns === null ? (
              <p className="text-md text-ink-subtle">Loading campaigns…</p>
            ) : eligible.length === 0 ? (
              <p className="text-md text-ink-subtle">No campaign can take leads right now (only DRAFT or PAUSED campaigns can). Create a new one.</p>
            ) : (
              <ul className="max-h-[320px] divide-y divide-line overflow-y-auto rounded-lg border border-line">
                {eligible.map((c) => (
                  <li key={c.id}>
                    <label className="flex cursor-pointer items-center gap-3 px-3.5 py-2.5 hover:bg-surface-hover">
                      <input type="radio" name="campaign" checked={campaignId === c.id} onChange={() => setCampaignId(c.id)} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-ink">{c.name}</span>
                        <span className="text-sm text-ink-subtle">
                          {c.industry} · {c.location}
                        </span>
                      </span>
                      <Badge tone="neutral">{c.status}</Badge>
                      <Badge tone={c.testMode ? "warning" : "danger"}>{c.testMode ? "TEST" : "LIVE"}</Badge>
                    </label>
                  </li>
                ))}
              </ul>
            )}
            {other.length > 0 && <p className="text-xs text-ink-subtle">{other.length} running or finished campaign(s) hidden — they can't take new leads.</p>}
            <label className="flex items-center gap-2 text-md text-ink">
              <input type="checkbox" checked={excludeDuplicates} onChange={(e) => setExcludeDuplicates(e.target.checked)} />
              Skip leads merged as duplicates
            </label>
            <p className="text-xs text-ink-subtle">
              Leads without an email, with an invalid/disposable email, marked do-not-contact or rejected, or on the suppression list
              (unsubscribed, bounced, complained) are always skipped. A lead already in the campaign is never added twice.
            </p>
          </div>
        )}
      </Modal>
      <NewCampaignModal
        open={creating}
        onOpenChange={setCreating}
        defaultDiscoveryMode="lead_database"
        onCreated={(c) => {
          setCreating(false);
          load().then(() => setCampaignId(c.id));
        }}
      />
    </>
  );
}
