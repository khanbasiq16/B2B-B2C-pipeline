"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  Briefcase,
  Download,
  Loader2,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Radio,
  RotateCcw,
  Search,
  Square,
  Trash2,
  Upload,
} from "lucide-react";
import { LiveActivityPanel } from "@/components/activity/LiveActivityPanel";
import { NewCampaignModal } from "@/components/campaigns/NewCampaignModal";
import { CampaignRunHistory } from "@/components/campaigns/CampaignRunHistory";
import { DiscoveryPanel } from "@/components/campaigns/DiscoveryPanel";
import { CampaignDiscoveryPanel } from "@/components/campaigns/CampaignDiscoveryPanel";
import { SendModeControl } from "@/components/campaigns/SendModeControl";
import { RerunCampaignModal } from "@/components/campaigns/RerunCampaignModal";
import { DashboardShell } from "@/components/layout/DashboardShell";
import { PipelineMetrics } from "@/components/dashboard/PipelineMetrics";
import { LeadsWorkspace } from "@/components/leads/LeadsWorkspace";
import { Badge } from "@/components/ui/Badge";
import { Button, buttonClass } from "@/components/ui/Button";
import {
  DropdownContent,
  DropdownItem,
  DropdownMenu,
  DropdownSeparator,
  DropdownTrigger,
} from "@/components/ui/DropdownMenu";
import { ErrorState } from "@/components/ui/EmptyState";
import { ConfirmDialog } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/Tabs";
import { OutreachPanel } from "@/components/campaigns/OutreachPanel";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, apiUrl, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDate, formatTime } from "@/lib/format";
import { campaignEffectiveStatus, campaignStatusLabel, campaignStatusTone, isCampaignActive } from "@/lib/leadStatus";
import { useAuthGuard } from "@/lib/useAuthGuard";
import type { Campaign, LeadStats, LiveLogsResponse } from "@/types";

const POLL_MS = 3000;

interface CurrentActivity {
  companyName: string;
  email: string | null;
  message: string;
  createdAt: string;
}

function currentLeadActivity(logs: LiveLogsResponse | null): CurrentActivity | null {
  if (!logs) return null;

  let current: CurrentActivity | null = null;
  let currentTime = 0;

  for (const leadLog of logs.leadLogs) {
    const event = leadLog.events[leadLog.events.length - 1];
    if (!event) continue;

    const eventTime = new Date(event.createdAt).getTime();
    if (!current || eventTime >= currentTime) {
      currentTime = eventTime;
      current = {
        companyName: leadLog.lead.companyName,
        email: leadLog.lead.email ?? null,
        message: event.message,
        createdAt: event.createdAt,
      };
    }
  }

  return current;
}

function LiveWorkingLeadCard({
  activity,
  live,
  roomy = false,
}: {
  activity: CurrentActivity | null;
  live: boolean;
  roomy?: boolean;
}) {
  if (!live) return null;

  return (
    <div className="rounded-lg border border-accent-border bg-accent-soft px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-accent">
          <Radio size={11} className="animate-pulse-dot" />
          Currently processing
        </p>
        {activity && (
          <span className="tabular text-xs text-ink-subtle">{formatTime(activity.createdAt)}</span>
        )}
      </div>
      {activity ? (
        <div className={roomy ? "mt-3 grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]" : "mt-1"}>
          <div className="min-w-0">
            <p className="truncate text-md font-semibold text-ink">{activity.companyName}</p>
            <p className="mt-0.5 truncate text-sm text-ink-muted">
              {activity.email ?? "Email lookup in progress"}
            </p>
          </div>
          <p className="min-w-0 break-words text-sm leading-relaxed text-ink-muted">
            {activity.message}
          </p>
        </div>
      ) : (
        <>
          <Skeleton className="mt-2 h-3.5 w-40" />
          <Skeleton className="mt-2 h-3 w-52" />
        </>
      )}
    </div>
  );
}

export default function CampaignDetailPage() {
  const ready = useAuthGuard();
  if (!ready) return null;
  return <CampaignDetail />;
}

function CampaignDetail() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();
  const campaignId = params.id as string;

  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [stats, setStats] = useState<LeadStats | null>(null);
  const [logs, setLogs] = useState<LiveLogsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [rerunOpen, setRerunOpen] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const [toppingUp, setToppingUp] = useState(false);

  const tab = searchParams.get("tab") ?? "overview";

  function setTab(next: string) {
    const qs = new URLSearchParams(searchParams.toString());
    qs.set("tab", next);
    router.replace(`/campaigns/${campaignId}?${qs.toString()}`, { scroll: false });
  }

  const load = useCallback(async () => {
    try {
      const c = await apiFetch<{ campaign: Campaign }>(`/api/campaigns/${campaignId}`);
      const runParam = c.campaign.currentCampaignRunId ? `&campaignRunId=${c.campaign.currentCampaignRunId}` : "";
      const [s, l] = await Promise.all([
        apiFetch<{ stats: LeadStats }>(`/api/stats/overview?campaignId=${campaignId}${runParam}`),
        apiFetch<LiveLogsResponse>(`/api/campaigns/${campaignId}/live-logs${runParam ? `?campaignRunId=${c.campaign.currentCampaignRunId}` : ""}`),
      ]);
      setCampaign(c.campaign);
      setStats(s.stats);
      setLogs(l);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load campaign");
    }
  }, [campaignId]);

  useEffect(() => {
    load();
    const id = setInterval(load, POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  async function doAction(action: "start" | "pause" | "resume" | "stop") {
    setPendingAction(action);
    try {
      await apiFetch(`/api/campaigns/${campaignId}/${action}`, { method: "POST" });
      toast(`Campaign ${action === "stop" ? "stopped" : `${action}ed`}`);
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : `Failed to ${action}`, "error");
    } finally {
      setPendingAction(null);
    }
  }

  async function deleteCampaign() {
    setDeleting(true);
    try {
      await apiFetch(`/api/campaigns/${campaignId}`, { method: "DELETE" });
      toast("Campaign deleted");
      router.push("/campaigns");
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to delete", "error");
      setDeleting(false);
    }
  }

  async function doRerun() {
    setRerunning(true);
    try {
      await apiFetch(`/api/campaigns/${campaignId}/rerun`, { method: "POST" });
      toast("Campaign re-run started");
      setRerunOpen(false);
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to re-run campaign", "error");
    } finally {
      setRerunning(false);
    }
  }

  async function fillMissingLeads() {
    if (!campaign) return;
    setToppingUp(true);
    try {
      const missing = Math.max(campaign.targetLeadCount - totalLeads, 0);
      await apiFetch(`/api/campaigns/${campaignId}/top-up`, { method: "POST" });
      toast(`Searching for ${missing} missing lead${missing === 1 ? "" : "s"}`);
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to fill missing leads", "error");
    } finally {
      setToppingUp(false);
    }
  }

  async function importCsv(file: File) {
    const form = new FormData();
    form.append("file", file);
    try {
      const res = await fetch(apiUrl(`/api/campaigns/${campaignId}/import-csv`), {
        method: "POST",
        credentials: "include",
        body: form,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Import failed");
      toast(
        `Imported ${data.inserted} leads · skipped ${data.skippedInvalid} invalid, ${data.skippedDuplicate} duplicate`
      );
      load();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  }

  const live = campaign ? isCampaignActive(campaign.status) : false;
  const activeLead = useMemo(() => currentLeadActivity(logs), [logs]);
  const canRerun = campaign ? ["DRAFT", "COMPLETED", "COMPLETED_WITH_WARNINGS", "FAILED"].includes(campaign.status) : false;
  // Every lead that has reached the email stage, matching what the Emails tab lists.
  const emailCount = stats
    ? stats.emailReady + stats.emailsSent + stats.failed + stats.replies + stats.unsubscribed
    : undefined;
  const totalLeads = stats?.totalLeads ?? campaign?.scrapedCount ?? 0;
  const displayStatus = campaign ? campaignEffectiveStatus(campaign, totalLeads) : null;
  const canTopUp =
    campaign &&
    displayStatus === "COMPLETED_WITH_WARNINGS" &&
    totalLeads < campaign.targetLeadCount &&
    !live;
  const pct =
    campaign && campaign.targetLeadCount > 0
      ? Math.min(100, Math.round((totalLeads / campaign.targetLeadCount) * 100))
      : 0;

  return (
    <DashboardShell
      breadcrumbs={[{ label: "Campaigns", href: "/campaigns" }, { label: campaign?.name ?? "Campaign" }]}
    >
      <Link
        href="/campaigns"
        className="mb-4 inline-flex items-center gap-1.5 text-md text-ink-muted transition-colors hover:text-ink"
      >
        <ArrowLeft size={14} />
        Campaigns
      </Link>

      {error && <ErrorState message={error} onRetry={load} className="mb-4" />}

      <section className="mb-6 rounded-xl border border-line bg-surface">
        <div className="flex flex-col gap-5 p-5 xl:flex-row xl:items-start">
          <div className="flex min-w-0 flex-1 gap-3.5">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
              <Briefcase size={18} />
            </span>
            <div className="min-w-0 flex-1">
              {campaign ? (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="truncate text-2xl font-semibold tracking-tight text-ink">
                      {campaign.name}
                    </h1>
                    {live ? (
                      <Badge tone="accent" dot pulse>
                        LIVE
                      </Badge>
                    ) : (
                      <Badge tone={campaignStatusTone(displayStatus ?? campaign.status)}>
                        {campaignStatusLabel(displayStatus ?? campaign.status)}
                      </Badge>
                    )}
                  </div>
                  <p className="mt-1 truncate text-md text-ink-muted">
                    {campaign.industry} · {campaign.location}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2 text-xs text-ink-muted">
                    <span className="rounded-full border border-line bg-surface-raised px-2.5 py-1">
                      Lead Source:{" "}
                      {campaign.discoveryMode === "lead_database"
                        ? "Lead Database · Lead Discovery"
                        : campaign.discoveryMode === "search_capture"
                          ? "Google Search · Chrome extension"
                          : `${campaign.sourceProvider ?? "Default"} · ${campaign.sourceScraper ?? "Active scraper"}`}
                    </span>
                    <SendModeControl campaign={campaign} onChanged={load} />
                    {campaign.sourceActorId && (
                      <span className="rounded-full border border-line bg-surface-raised px-2.5 py-1 font-mono">
                        Actor: {campaign.sourceActorId}
                      </span>
                    )}
                  </div>
                  <p className="mt-2 text-sm text-ink-subtle">
                    Created: {formatDate(campaign.createdAt)}
                    {displayStatus && ["COMPLETED", "COMPLETED_WITH_WARNINGS"].includes(displayStatus) && ` • Completed: ${formatDate(campaign.updatedAt)}`}
                  </p>
                </>
              ) : (
                <div className="space-y-2">
                  <Skeleton className="h-6 w-56" />
                  <Skeleton className="h-3 w-64" />
                  <Skeleton className="h-2.5 w-40" />
                </div>
              )}
            </div>
          </div>

          <div className="w-full shrink-0 xl:max-w-[380px]">
            <div className="flex items-baseline justify-between gap-3">
              <span className="tabular text-md font-medium text-ink">
                {totalLeads} / {campaign?.targetLeadCount ?? 0} Leads{displayStatus === "COMPLETED_WITH_WARNINGS" ? " found" : ""}
              </span>
              <span className="tabular text-md font-semibold text-ink-muted">{pct}%</span>
            </div>
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-surface-hover">
              <div
                className={cn(
                  "h-full rounded-full transition-all duration-500",
                  displayStatus === "COMPLETED_WITH_WARNINGS" ? "bg-warning" : "bg-accent"
                )}
                style={{ width: `${pct}%` }}
              />
            </div>
            {live && (
              <div className="mt-3">
                <LiveWorkingLeadCard activity={activeLead} live={live} />
              </div>
            )}
          </div>
        </div>

        {campaign?.lastError && (
          <p className="border-t border-line px-5 py-3 text-sm text-danger">{campaign.lastError}</p>
        )}

        <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3.5">
          {campaign?.status === "DRAFT" && (
            <Button
              variant="primary"
              size="lg"
              className="h-10"
              disabled={pendingAction !== null}
              onClick={() => doAction("start")}
            >
              {pendingAction === "start" ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
              Start Campaign
            </Button>
          )}
          {campaign && !["DRAFT", "PAUSED", "COMPLETED", "COMPLETED_WITH_WARNINGS", "FAILED"].includes(campaign.status) && (
            <Button size="lg" className="h-10" disabled={pendingAction !== null} onClick={() => doAction("pause")}>
              {pendingAction === "pause" ? <Loader2 size={13} className="animate-spin" /> : <Pause size={13} />}
              Pause
            </Button>
          )}
          {campaign?.status === "PAUSED" && (
            <Button
              variant="primary"
              size="lg"
              className="h-10"
              disabled={pendingAction !== null}
              onClick={() => doAction("resume")}
            >
              {pendingAction === "resume" ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
              Resume
            </Button>
          )}
          {campaign && !["COMPLETED", "COMPLETED_WITH_WARNINGS", "FAILED"].includes(campaign.status) && (
            <Button size="lg" className="h-10" disabled={pendingAction !== null} onClick={() => doAction("stop")}>
              {pendingAction === "stop" ? <Loader2 size={13} className="animate-spin" /> : <Square size={13} />}
              Stop
            </Button>
          )}

          <span className="flex-1" />

          {campaign && (
            <Button size="lg" className="h-10" onClick={() => setEditing(true)}>
              <Pencil size={13} />
              Edit
            </Button>
          )}

          {canTopUp && (
            <Button variant="primary" size="lg" className="h-10" disabled={toppingUp} onClick={fillMissingLeads}>
              {toppingUp ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
              Fill Missing Leads
            </Button>
          )}

          {campaign && canRerun && (
            <Button size="lg" className="h-10" onClick={() => setRerunOpen(true)}>
              <RotateCcw size={13} />
              Re-run
            </Button>
          )}

          <a
            href={apiUrl(`/api/campaigns/${campaignId}/export.csv`)}
            target="_blank"
            rel="noreferrer"
            className={buttonClass("secondary", "lg", "h-10")}
          >
            <Download size={14} />
            Export CSV
          </a>

          <DropdownMenu>
            <DropdownTrigger asChild>
              <Button size="icon" variant="ghost" aria-label="More campaign actions">
                <MoreHorizontal size={16} />
              </Button>
            </DropdownTrigger>
            <DropdownContent>
              <DropdownItem
                icon={<Upload size={13} />}
                onSelect={() => document.getElementById("import-csv-input")?.click()}
              >
                Import CSV
              </DropdownItem>
              <DropdownSeparator />
              <DropdownItem icon={<Trash2 size={13} />} destructive onSelect={() => setConfirmDelete(true)}>
                Delete Campaign
              </DropdownItem>
            </DropdownContent>
          </DropdownMenu>
          <input
            id="import-csv-input"
            type="file"
            accept=".csv"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) importCsv(file);
              e.target.value = "";
            }}
          />
        </div>
      </section>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          {campaign?.discoveryMode === "search_capture" && <TabsTrigger value="discovery">Discovery</TabsTrigger>}
          <TabsTrigger value="leads" count={campaign?.scrapedCount}>
            Leads
          </TabsTrigger>
          <TabsTrigger value="outreach">Outreach</TabsTrigger>
          <TabsTrigger value="activity">Live Activity</TabsTrigger>
          <TabsTrigger value="emails" count={emailCount}>
            Emails
          </TabsTrigger>
          <TabsTrigger value="runs" count={campaign?.runs?.length}>
            Run History
          </TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <div className="space-y-6">
            <PipelineMetrics stats={stats} />
            {campaign?.discoveryMode === "lead_database" && <CampaignDiscoveryPanel campaignId={campaignId} onLeadsChanged={load} />}
            <LiveActivityPanel logs={logs} live={live} title="Recent Activity" />
          </div>
        </TabsContent>

        {campaign?.discoveryMode === "search_capture" && (
          <TabsContent value="discovery">
            <DiscoveryPanel campaignId={campaignId} live={live} />
          </TabsContent>
        )}

        <TabsContent value="leads">
          <LeadsWorkspace
            campaignId={campaignId}
            title="Leads"
            subtitle={campaign ? `Prospects discovered for ${campaign.name}.` : "Prospects discovered."}
          />
        </TabsContent>

        <TabsContent value="outreach">{campaign ? <OutreachPanel campaign={campaign} /> : null}</TabsContent>

        <TabsContent value="activity">
          <div className="space-y-6">
            {campaign?.discoveryMode === "lead_database" && <CampaignDiscoveryPanel campaignId={campaignId} onLeadsChanged={load} />}
            <LiveWorkingLeadCard activity={activeLead} live={live} roomy />
            <LiveActivityPanel logs={logs} live={live} />
          </div>
        </TabsContent>

        <TabsContent value="emails">
          <LeadsWorkspace
            campaignId={campaignId}
            mode="emails"
            title="Emails"
            subtitle="Every email generated or sent for this campaign."
          />
        </TabsContent>

        <TabsContent value="runs">
          <CampaignRunHistory
            campaignId={campaignId}
            runs={campaign?.runs ?? []}
            currentRunId={campaign?.currentCampaignRunId ?? null}
          />
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete campaign?"
        destructive
        loading={deleting}
        confirmLabel="Delete campaign"
        message={
          <>
            <strong className="text-ink">{campaign?.name}</strong> and all {campaign?.scrapedCount ?? 0} of
            its leads will be permanently deleted. This cannot be undone.
          </>
        }
        onConfirm={deleteCampaign}
      />

      <NewCampaignModal
        open={editing}
        onOpenChange={setEditing}
        initial={campaign}
        mode="edit"
        onCreated={(updated) => {
          toast(`Campaign "${updated.name}" saved`);
          setCampaign(updated);
          setEditing(false);
          load();
        }}
      />

      <RerunCampaignModal
        open={rerunOpen}
        campaign={campaign}
        loading={rerunning}
        onOpenChange={setRerunOpen}
        onEditFirst={() => {
          setRerunOpen(false);
          setEditing(true);
        }}
        onRerun={doRerun}
      />
    </DashboardShell>
  );
}
