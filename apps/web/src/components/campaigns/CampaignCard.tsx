"use client";

import Link from "next/link";
import { Briefcase, Copy, Download, Eye, Loader2, MoreHorizontal, Pencil, Radio, RotateCcw, Search, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button, buttonClass } from "@/components/ui/Button";
import {
  DropdownContent,
  DropdownItem,
  DropdownMenu,
  DropdownSeparator,
  DropdownTrigger,
} from "@/components/ui/DropdownMenu";
import { Skeleton } from "@/components/ui/Skeleton";
import { apiUrl } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDate } from "@/lib/format";
import { campaignEffectiveStatus, campaignStatusLabel, campaignStatusTone, isCampaignActive } from "@/lib/leadStatus";
import type { Campaign, CampaignLiveStats } from "@/types";

/** What a running campaign is working on right now, from its live-logs feed. */
export interface CampaignActivity {
  companyName: string;
  message: string;
}

const STATS: { key: keyof CampaignLiveStats; label: string; tone: string }[] = [
  { key: "qualified", label: "Qualified", tone: "text-success" },
  { key: "emailReady", label: "Email Ready", tone: "text-[#a390ea]" },
  { key: "sent", label: "Sent", tone: "text-accent" },
  { key: "failed", label: "Failed", tone: "text-danger" },
  { key: "replies", label: "Replies", tone: "text-[#54bfc0]" },
  { key: "unsubscribed", label: "Unsubscribed", tone: "text-warning" },
];

/** Live counts when the API supplied them, else the stored counter columns. */
function statsOf(campaign: Campaign): CampaignLiveStats {
  return (
    campaign.liveStats ?? {
      scraped: campaign.scrapedCount,
      qualified: campaign.qualifiedCount,
      emailsFound: 0,
      emailReady: campaign.emailReadyCount,
      sent: campaign.emailsSent,
      failed: campaign.emailsFailed,
      replies: campaign.replies,
      unsubscribed: campaign.unsubscribed,
    }
  );
}

export function CampaignCard({
  campaign,
  activity,
  onDelete,
  onDuplicate,
  onEdit,
  onRerun,
  onTopUp,
  toppingUp = false,
}: {
  campaign: Campaign;
  activity?: CampaignActivity | null;
  onDelete: (campaign: Campaign) => void;
  onDuplicate: (campaign: Campaign) => void;
  onEdit: (campaign: Campaign) => void;
  onRerun: (campaign: Campaign) => void;
  onTopUp: (campaign: Campaign) => void;
  toppingUp?: boolean;
}) {
  const live = isCampaignActive(campaign.status);
  const canRerun = ["DRAFT", "COMPLETED", "COMPLETED_WITH_WARNINGS", "FAILED"].includes(campaign.status);
  const stats = statsOf(campaign);
  const scraped = campaign.liveStats?.scraped ?? campaign.scrapedCount;
  const displayStatus = campaignEffectiveStatus(campaign, scraped);
  const canTopUp = !live && displayStatus === "COMPLETED_WITH_WARNINGS" && scraped < campaign.targetLeadCount;
  const pct =
    campaign.targetLeadCount > 0
      ? Math.min(100, Math.round((scraped / campaign.targetLeadCount) * 100))
      : 0;

  return (
    <article className="rounded-xl border border-line bg-surface transition-colors hover:border-line-strong">
      <div className="flex flex-col gap-5 p-5 xl:flex-row xl:items-start">
        <div className="flex min-w-0 flex-1 gap-3.5">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
            <Briefcase size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Link
                href={`/campaigns/${campaign.id}`}
                className="truncate text-lg font-semibold text-ink transition-colors hover:text-accent"
              >
                {campaign.name}
              </Link>
              {live ? (
                <Badge tone="accent" dot pulse>
                  LIVE
                </Badge>
              ) : (
                <Badge tone={campaignStatusTone(displayStatus)}>
                  {campaignStatusLabel(displayStatus)}
                </Badge>
              )}
            </div>
            <p className="mt-1 truncate text-md text-ink-muted">
              {campaign.industry} · {campaign.location}
            </p>
            <p className="mt-2 text-sm text-ink-subtle">
              Created: {formatDate(campaign.createdAt)}
              {["COMPLETED", "COMPLETED_WITH_WARNINGS"].includes(displayStatus) && ` • Completed: ${formatDate(campaign.updatedAt)}`}
            </p>
          </div>
        </div>

        <div className="w-full shrink-0 xl:max-w-[380px]">
          <div className="flex items-baseline justify-between gap-3">
            <span className="tabular text-md font-medium text-ink">
              {scraped} / {campaign.targetLeadCount} Leads{displayStatus === "COMPLETED_WITH_WARNINGS" ? " found" : ""}
            </span>
            <span className="tabular text-md font-semibold text-ink-muted">{pct}%</span>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-surface-hover">
            <div
              className={cn(
                "h-full rounded-full transition-all duration-500",
                live
                  ? "bg-accent"
                  : displayStatus === "FAILED"
                    ? "bg-danger"
                    : displayStatus === "COMPLETED_WITH_WARNINGS"
                      ? "bg-warning"
                      : "bg-accent"
              )}
              style={{ width: `${pct}%` }}
            />
          </div>

          {live && (
            <div className="mt-3 rounded-lg border border-accent-border bg-accent-soft px-3 py-2.5">
              <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-accent">
                <Radio size={11} className="animate-pulse-dot" />
                Currently processing
              </p>
              {activity ? (
                <>
                  <p className="mt-1 truncate text-md font-medium text-ink">{activity.companyName}</p>
                  <p className="mt-0.5 truncate text-sm text-ink-muted">{activity.message}</p>
                </>
              ) : (
                <>
                  <Skeleton className="mt-1.5 h-3 w-32" />
                  <Skeleton className="mt-1.5 h-2.5 w-40" />
                </>
              )}
            </div>
          )}
        </div>
      </div>

      <dl className="grid grid-cols-3 gap-px border-t border-line bg-line sm:grid-cols-6">
        {STATS.map((stat) => (
          <div key={stat.key} className="bg-surface px-3 py-3.5 text-center">
            <dd className={cn("tabular text-xl font-semibold leading-none", stat.tone)}>
              {stats[stat.key]}
            </dd>
            <dt className="mt-1.5 truncate text-2xs font-medium uppercase tracking-wider text-ink-subtle">
              {stat.label}
            </dt>
          </div>
        ))}
      </dl>

      {campaign.lastError && (
        <p className="border-t border-line px-5 py-3 text-sm text-danger">{campaign.lastError}</p>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3.5">
        <Link href={`/campaigns/${campaign.id}`} className={buttonClass("secondary", "lg", "h-10")}>
          <Eye size={14} />
          {live ? "View Live Activity" : "View Campaign"}
        </Link>
        {canTopUp && (
          <Button variant="primary" size="lg" className="h-10" disabled={toppingUp} onClick={() => onTopUp(campaign)}>
            {toppingUp ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
            Fill Missing Leads
          </Button>
        )}
        <span className="flex-1" />
        <DropdownMenu>
          <DropdownTrigger asChild>
            <Button size="icon" variant="ghost" aria-label={`Actions for ${campaign.name}`}>
              <MoreHorizontal size={16} />
            </Button>
          </DropdownTrigger>
          <DropdownContent>
            <DropdownItem icon={<Eye size={13} />} onSelect={() => (window.location.href = `/campaigns/${campaign.id}`)}>
              View
            </DropdownItem>
            <DropdownItem
              icon={<Download size={13} />}
              onSelect={() => window.open(apiUrl(`/api/campaigns/${campaign.id}/export.csv`), "_blank")}
            >
              Export CSV
            </DropdownItem>
            <DropdownItem icon={<Copy size={13} />} onSelect={() => onDuplicate(campaign)}>
              Duplicate
            </DropdownItem>
            <DropdownItem icon={<Pencil size={13} />} onSelect={() => onEdit(campaign)}>
              Edit
            </DropdownItem>
            {canRerun && (
              <DropdownItem icon={<RotateCcw size={13} />} onSelect={() => onRerun(campaign)}>
                Re-run
              </DropdownItem>
            )}
            <DropdownSeparator />
            <DropdownItem icon={<Trash2 size={13} />} destructive onSelect={() => onDelete(campaign)}>
              Delete
            </DropdownItem>
          </DropdownContent>
        </DropdownMenu>
      </div>
    </article>
  );
}

export function CampaignCardSkeleton() {
  return (
    <div className="rounded-xl border border-line bg-surface">
      <div className="flex gap-3.5 p-5">
        <Skeleton className="h-11 w-11 rounded-xl" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-3 w-64" />
          <Skeleton className="h-2.5 w-40" />
        </div>
        <div className="hidden w-[320px] space-y-2 xl:block">
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-2 w-full rounded-full" />
        </div>
      </div>
      <div className="grid grid-cols-3 gap-px border-t border-line bg-line sm:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="bg-surface px-3 py-3.5">
            <Skeleton className="mx-auto h-5 w-8" />
            <Skeleton className="mx-auto mt-2 h-2 w-14" />
          </div>
        ))}
      </div>
      <div className="border-t border-line px-5 py-3.5">
        <Skeleton className="h-10 w-36 rounded-md" />
      </div>
    </div>
  );
}
