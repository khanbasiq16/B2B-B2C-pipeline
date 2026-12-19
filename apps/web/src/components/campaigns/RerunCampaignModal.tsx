"use client";

import { Loader2, Pencil, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import type { Campaign } from "@/types";

export function RerunCampaignModal({
  campaign,
  open,
  loading,
  onOpenChange,
  onEditFirst,
  onRerun,
}: {
  campaign: Campaign | null;
  open: boolean;
  loading: boolean;
  onOpenChange: (open: boolean) => void;
  onEditFirst: () => void;
  onRerun: () => void;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Re-run campaign"
      description="Start a fresh run while keeping prior leads, events, and results in history."
      className="max-w-[480px]"
      footer={
        <>
          <Button onClick={onEditFirst} disabled={loading}>
            <Pencil size={13} />
            Edit settings first
          </Button>
          <span className="flex-1" />
          <Button onClick={() => onOpenChange(false)} disabled={loading}>
            Cancel
          </Button>
          <Button variant="primary" onClick={onRerun} disabled={loading}>
            {loading ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />}
            Re-run now
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-base text-ink-muted">
        <p>
          {campaign ? (
            <>
              This will create a new run for <span className="font-medium text-ink">{campaign.name}</span>.
            </>
          ) : (
            "This will create a new campaign run."
          )}
        </p>
        <div className="rounded-lg border border-line bg-surface-raised p-3">
          <p className="text-sm font-medium text-ink">{campaign?.industry ?? "Campaign"}</p>
          <p className="mt-1 text-sm text-ink-subtle">
            {campaign?.location ?? "Current location"} - {campaign?.targetLeadCount ?? 0} leads
          </p>
        </div>
      </div>
    </Modal>
  );
}
