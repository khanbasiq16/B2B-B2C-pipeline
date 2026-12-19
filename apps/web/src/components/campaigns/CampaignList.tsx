"use client";

import { useState } from "react";
import { Plus, Target } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { EmptyState, ErrorState } from "@/components/ui/EmptyState";
import { ConfirmDialog } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import { CampaignCard, CampaignCardSkeleton, type CampaignActivity } from "./CampaignCard";
import { NewCampaignModal, type CampaignDraft } from "./NewCampaignModal";
import { RerunCampaignModal } from "./RerunCampaignModal";
import type { Campaign } from "@/types";

export function CampaignList({
  campaigns,
  activity,
  error,
  reload,
  newOpen,
  onNewOpenChange,
  limit,
  emptyMessage = "Create your first lead generation campaign to start discovering prospects.",
}: {
  campaigns: Campaign[] | null;
  activity: Record<string, CampaignActivity>;
  error: string | null;
  reload: () => void;
  newOpen: boolean;
  onNewOpenChange: (open: boolean) => void;
  /** Cap shown on the dashboard; omit to show all. */
  limit?: number;
  emptyMessage?: string;
}) {
  const toast = useToast();
  const [confirmDelete, setConfirmDelete] = useState<Campaign | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [duplicate, setDuplicate] = useState<CampaignDraft | null>(null);
  const [editing, setEditing] = useState<Campaign | null>(null);
  const [rerun, setRerun] = useState<Campaign | null>(null);
  const [rerunning, setRerunning] = useState(false);
  const [toppingUpId, setToppingUpId] = useState<string | null>(null);

  async function doDelete() {
    if (!confirmDelete) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/campaigns/${confirmDelete.id}`, { method: "DELETE" });
      toast(`Deleted "${confirmDelete.name}"`);
      setConfirmDelete(null);
      reload();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to delete campaign", "error");
    } finally {
      setDeleting(false);
    }
  }

  function onDuplicate(campaign: Campaign) {
    setDuplicate({
      name: `${campaign.name} (copy)`,
      description: campaign.description,
      industry: campaign.industry,
      location: campaign.location,
      searchKeywords: campaign.searchKeywords,
      targetLeadCount: campaign.targetLeadCount,
      emailSubjectTemplate: campaign.emailSubjectTemplate,
      emailBodyTemplate: campaign.emailBodyTemplate,
      senderName: campaign.senderName,
      outreachStrategy: campaign.outreachStrategy,
      customPitch: campaign.customPitch,
      emailDetailLevel: campaign.emailDetailLevel,
      emailTone: campaign.emailTone,
      customTone: campaign.customTone,
      scraperConfigId: campaign.scraperConfigId,
    });
    onNewOpenChange(true);
  }

  async function doRerun() {
    if (!rerun) return;
    setRerunning(true);
    try {
      await apiFetch(`/api/campaigns/${rerun.id}/rerun`, { method: "POST" });
      toast(`Re-run started for "${rerun.name}"`);
      setRerun(null);
      reload();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to re-run campaign", "error");
    } finally {
      setRerunning(false);
    }
  }

  async function doTopUp(campaign: Campaign) {
    setToppingUpId(campaign.id);
    try {
      const current = campaign.liveStats?.scraped ?? campaign.scrapedCount;
      const missing = Math.max(campaign.targetLeadCount - current, 0);
      await apiFetch(`/api/campaigns/${campaign.id}/top-up`, { method: "POST" });
      toast(`Searching for ${missing} missing lead${missing === 1 ? "" : "s"} in "${campaign.name}"`);
      reload();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to fill missing leads", "error");
    } finally {
      setToppingUpId(null);
    }
  }

  const shown = campaigns && limit ? campaigns.slice(0, limit) : campaigns;

  return (
    <>
      {error && <ErrorState message={error} onRetry={reload} className="mb-4" />}

      {shown === null ? (
        <div className="space-y-4">
          <CampaignCardSkeleton />
          <CampaignCardSkeleton />
        </div>
      ) : shown.length === 0 ? (
        <div className="rounded-xl border border-line bg-surface">
          <EmptyState
            icon={<Target size={18} />}
            title="No campaigns yet"
            message={emptyMessage}
            action={
              <Button
                variant="primary"
                size="lg"
                className="h-10"
                onClick={() => {
                  setDuplicate(null);
                  onNewOpenChange(true);
                }}
              >
                <Plus size={14} />
                New Campaign
              </Button>
            }
          />
        </div>
      ) : (
        <div className="space-y-4">
          {shown.map((campaign) => (
            <CampaignCard
              key={campaign.id}
              campaign={campaign}
              activity={activity[campaign.id] ?? null}
              onDelete={setConfirmDelete}
              onDuplicate={onDuplicate}
              onEdit={setEditing}
              onRerun={setRerun}
              onTopUp={doTopUp}
              toppingUp={toppingUpId === campaign.id}
            />
          ))}
        </div>
      )}

      <NewCampaignModal
        open={newOpen}
        onOpenChange={(open) => {
          onNewOpenChange(open);
          if (!open) setDuplicate(null);
        }}
        initial={duplicate}
        onCreated={(campaign) => {
          toast(`Campaign "${campaign.name}" created`);
          reload();
        }}
      />

      <NewCampaignModal
        open={Boolean(editing)}
        onOpenChange={(open) => !open && setEditing(null)}
        initial={editing}
        mode="edit"
        onCreated={(campaign) => {
          toast(`Campaign "${campaign.name}" saved`);
          setEditing(null);
          reload();
        }}
      />

      <RerunCampaignModal
        open={Boolean(rerun)}
        campaign={rerun}
        loading={rerunning}
        onOpenChange={(open) => !open && setRerun(null)}
        onEditFirst={() => {
          if (rerun) setEditing(rerun);
          setRerun(null);
        }}
        onRerun={doRerun}
      />

      <ConfirmDialog
        open={Boolean(confirmDelete)}
        onOpenChange={(open) => !open && setConfirmDelete(null)}
        title="Delete campaign?"
        destructive
        loading={deleting}
        confirmLabel="Delete campaign"
        message={
          <>
            <strong className="text-ink">{confirmDelete?.name}</strong> and all{" "}
            {confirmDelete?.scrapedCount ?? 0} of its leads will be permanently deleted. This cannot be
            undone.
          </>
        }
        onConfirm={doDelete}
      />
    </>
  );
}
