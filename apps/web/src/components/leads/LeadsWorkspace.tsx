"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Ban, Download, Mail, Plus, Users, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/Modal";
import { EmptyState, ErrorState } from "@/components/ui/EmptyState";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import { formatLocation } from "@/lib/format";
import { ACTION_SUCCESS_MESSAGE, type LeadActionId } from "@/lib/leadActions";
import { useElementWidth } from "@/lib/useElementWidth";
import { EMAIL_ACTIVITY_STATUSES } from "@/lib/leadStatus";
import { EmailsTable } from "./EmailsTable";
import { AddLeadModal } from "./AddLeadModal";
import { DEFAULT_VISIBLE_COLUMNS, type ColumnId } from "./columns";
import { LeadCardList } from "./LeadCardList";
import { LeadDrawer, type DrawerTab } from "./LeadDrawer";
import { buildLeadQuery, EMPTY_FILTERS, hasActiveFilters, type LeadFilters } from "./leadFilters";
import { LeadsPagination } from "./LeadsPagination";
import { LeadStatCards } from "./LeadStatCards";
import { LeadsTable } from "./LeadsTable";
import { LeadsToolbar } from "./LeadsToolbar";
import type { Lead, LeadStats } from "@/types";

const POLL_MS = 5000;

/** Below this the table can't hold enough columns to beat the card layout. */
const TABLE_MIN_WIDTH = 660;

export function LeadsWorkspace({
  campaignId,
  mode = "leads",
  title = "Leads",
  subtitle = "Manage, analyze and contact your discovered prospects.",
  showHeader = true,
}: {
  /** When set, the workspace is scoped to one campaign. */
  campaignId?: string;
  /** "emails" restricts rows to leads that have reached the email stage. */
  mode?: "leads" | "emails";
  title?: string;
  subtitle?: string;
  showHeader?: boolean;
}) {
  const toast = useToast();
  const [listRef, listWidth] = useElementWidth<HTMLDivElement>();

  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<LeadStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [filters, setFilters] = useState<LeadFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [visibleColumns, setVisibleColumns] = useState<Set<ColumnId>>(
    new Set(DEFAULT_VISIBLE_COLUMNS)
  );

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [pendingActions, setPendingActions] = useState<Record<string, LeadActionId>>({});
  const [drawer, setDrawer] = useState<{ lead: Lead; tab: DrawerTab } | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [confirmBlock, setConfirmBlock] = useState<Lead | null>(null);
  const [confirmBulkBlock, setConfirmBulkBlock] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);

  // Deep link: /campaigns/:id?tab=leads&lead=<id> opens straight into a lead.
  const searchParams = useSearchParams();
  const deepLinkId = searchParams.get("lead");
  const openedDeepLink = useRef<string | null>(null);

  useEffect(() => {
    if (!deepLinkId || openedDeepLink.current === deepLinkId) return;
    openedDeepLink.current = deepLinkId;
    apiFetch<{ lead: Lead }>(`/api/leads/${deepLinkId}`)
      .then((data) => setDrawer({ lead: data.lead, tab: "overview" }))
      .catch(() => {});
  }, [deepLinkId]);

  // Debounce the search box so typing doesn't fire a request per keystroke.
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setDebouncedSearch(filters.search), 300);
    return () => clearTimeout(id);
  }, [filters.search]);

  const query = useMemo(() => {
    const base = buildLeadQuery({ ...filters, search: debouncedSearch }, page, pageSize);
    // In emails mode, rows are restricted to leads that have actually reached
    // the email stage — unless the user picked a specific status themselves.
    if (mode === "emails" && !filters.emailStatus) {
      return `${base}&emailStatuses=${EMAIL_ACTIVITY_STATUSES.join(",")}`;
    }
    return base;
  }, [filters, debouncedSearch, page, pageSize, mode]);

  const listPath = campaignId ? `/api/campaigns/${campaignId}/leads` : "/api/leads";
  const statsPath = campaignId ? `/api/stats/overview?campaignId=${campaignId}` : "/api/stats/overview";

  // Keeps polling from clobbering an in-flight optimistic row update.
  const pendingRef = useRef(pendingActions);
  pendingRef.current = pendingActions;

  const load = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      try {
        const [listData, statsData] = await Promise.all([
          apiFetch<{ leads: Lead[]; total: number }>(`${listPath}?${query}`),
          apiFetch<{ stats: LeadStats }>(statsPath),
        ]);
        setLeads(listData.leads);
        setTotal(listData.total);
        setStats(statsData.stats);
        setError(null);
        // Keep the open drawer in sync with freshly polled data.
        setDrawer((current) => {
          if (!current) return current;
          const updated = listData.leads.find((l) => l.id === current.lead.id);
          return updated ? { ...current, lead: updated } : current;
        });
      } catch (err) {
        if (!opts.silent) {
          setError(err instanceof ApiError ? err.message : "Failed to load leads");
        }
      }
    },
    [listPath, statsPath, query]
  );

  useEffect(() => {
    setLeads(null);
    load();
  }, [load]);

  useEffect(() => {
    const id = setInterval(() => {
      if (Object.keys(pendingRef.current).length === 0) load({ silent: true });
    }, POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  // Reset to page 1 whenever the result set changes shape.
  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, filters.qualificationStatus, filters.emailStatus, filters.minOpportunityScore, filters.location, filters.hasEmail, filters.minRating, pageSize]);

  /* ---------------------------------------------------------------- */

  async function runAction(lead: Lead, action: LeadActionId) {
    if (action === "block") {
      setConfirmBlock(lead);
      return;
    }
    await executeAction(lead, action);
  }

  async function executeAction(lead: Lead, action: LeadActionId) {
    setPendingActions((p) => ({ ...p, [lead.id]: action }));
    try {
      const result = await apiFetch<{ outcome?: { status: string; error?: string }; retried?: string }>(
        `/api/leads/${lead.id}/${action}`,
        { method: "POST" }
      );

      // Refresh just this row so the table updates without a full reload.
      const fresh = await apiFetch<{ lead: Lead }>(`/api/leads/${lead.id}`);
      applyLeadUpdate(fresh.lead);

      if (result.outcome?.status === "failed") {
        toast(result.outcome.error ?? "Email send failed", "error");
      } else {
        toast(ACTION_SUCCESS_MESSAGE[action], "success");
      }
      load({ silent: true });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : `Failed to ${action}`, "error");
    } finally {
      setPendingActions((p) => {
        const next = { ...p };
        delete next[lead.id];
        return next;
      });
    }
  }

  function applyLeadUpdate(updated: Lead) {
    setLeads((current) =>
      current ? current.map((l) => (l.id === updated.id ? { ...l, ...updated } : l)) : current
    );
    setDrawer((current) =>
      current && current.lead.id === updated.id ? { ...current, lead: { ...current.lead, ...updated } } : current
    );
  }

  async function bulkBlock() {
    setBulkBusy(true);
    const ids = [...selectedIds];
    let blocked = 0;
    for (const id of ids) {
      try {
        await apiFetch(`/api/leads/${id}/block`, { method: "POST" });
        blocked++;
      } catch {
        /* keep going — report the total at the end */
      }
    }
    setBulkBusy(false);
    setConfirmBulkBlock(false);
    setSelectedIds(new Set());
    toast(
      blocked === ids.length
        ? `Blocked ${blocked} lead${blocked === 1 ? "" : "s"}`
        : `Blocked ${blocked} of ${ids.length} leads`,
      blocked === ids.length ? "success" : "error"
    );
    load({ silent: true });
  }

  /* ---------------------------------------------------------------- */

  function exportCsv(onlySelected: boolean) {
    if (!leads) return;
    setExporting(true);
    try {
      const rows = onlySelected ? leads.filter((l) => selectedIds.has(l.id)) : leads;
      const header = [
        "Company",
        "Website",
        "Email",
        "Phone",
        "Location",
        "Rating",
        "Reviews",
        "Opportunity Score",
        "Qualification",
        "Email Status",
        "Email Subject",
        "Sent At",
        "Error",
      ];
      const body = rows.map((l) => [
        l.companyName,
        l.website ?? "",
        l.email ?? "",
        l.phone ?? "",
        formatLocation(l),
        l.rating ?? "",
        l.reviewCount ?? "",
        l.websiteOpportunityScore ?? "",
        l.qualificationStatus,
        l.emailStatus,
        l.emailSubject ?? "",
        l.emailSentAt ?? "",
        l.emailError ?? l.lastError ?? "",
      ]);
      const csv = [header, ...body]
        .map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
        .join("\r\n");

      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `leads-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      URL.revokeObjectURL(url);
      toast(`Exported ${rows.length} lead${rows.length === 1 ? "" : "s"}`);
    } finally {
      setExporting(false);
    }
  }

  /* ---------------------------------------------------------------- */

  const locations = useMemo(() => {
    if (!leads) return [];
    const set = new Set<string>();
    for (const lead of leads) {
      const loc = formatLocation(lead);
      if (loc) set.add(loc);
    }
    return [...set].sort();
  }, [leads]);

  function toggleColumn(id: ColumnId) {
    setVisibleColumns((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleRow(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll(checked: boolean) {
    if (!leads) return;
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const lead of leads) {
        if (checked) next.add(lead.id);
        else next.delete(lead.id);
      }
      return next;
    });
  }

  const filtersActive = hasActiveFilters({ ...filters, search: debouncedSearch });
  const selectedCount = selectedIds.size;

  return (
    <div className="space-y-5">
      {showHeader && (
        <header className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <div className="min-w-0 flex-1">
            <h1 className="text-2xl font-semibold tracking-tight text-ink">{title}</h1>
            <p className="mt-1 text-md text-ink-muted">{subtitle}</p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="lg"
              className="h-10"
              onClick={() => exportCsv(false)}
              disabled={exporting || !leads?.length}
            >
              <Download size={13} />
              Export
            </Button>
            {mode === "leads" && (
              <Button size="lg" variant="primary" className="h-10" onClick={() => setAddOpen(true)}>
                <Plus size={14} />
                Add Lead
              </Button>
            )}
          </div>
        </header>
      )}

      {mode === "leads" && <LeadStatCards stats={stats} />}

      <LeadsToolbar
        filters={filters}
        onFiltersChange={setFilters}
        visibleColumns={visibleColumns}
        onToggleColumn={toggleColumn}
        onExport={() => exportCsv(selectedCount > 0)}
        exporting={exporting}
        locations={locations}
        searchPlaceholder={mode === "emails" ? "Search by recipient or company…" : "Search leads…"}
        showColumns={mode === "leads"}
      />

      {error && <ErrorState message={error} onRetry={() => load()} />}

      {/* overflow-clip keeps wide tables tidy without creating a nested scroll area. */}
      <div ref={listRef} className="overflow-clip rounded-xl border border-line bg-surface shadow-card">
        {selectedCount > 0 && (
          <div className="flex flex-wrap items-center gap-3 border-b border-line bg-accent-soft px-4 py-2.5">
            <p className="text-base font-medium text-ink">
              {selectedCount} selected
            </p>
            <span className="flex-1" />
            <Button size="sm" onClick={() => exportCsv(true)} disabled={exporting}>
              <Download size={12} />
              Export selected
            </Button>
            <Button size="sm" variant="danger-ghost" onClick={() => setConfirmBulkBlock(true)}>
              <Ban size={12} />
              Block
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())} aria-label="Clear selection">
              <X size={13} />
            </Button>
          </div>
        )}

        {leads === null ? (
          <SkeletonRows rows={8} />
        ) : leads.length === 0 ? (
          filtersActive ? (
            <EmptyState
              icon={<Users size={18} />}
              title="No leads match these filters"
              message="Try loosening or clearing your filters to see more prospects."
              action={
                <Button onClick={() => setFilters(EMPTY_FILTERS)}>Clear filters</Button>
              }
            />
          ) : mode === "emails" ? (
            <EmptyState
              icon={<Mail size={18} />}
              title="No emails yet"
              message={
                campaignId
                  ? "Once this campaign generates and sends emails, each one appears here with its exact subject and body."
                  : "Emails appear here as soon as a campaign generates and sends them."
              }
            />
          ) : (
            <EmptyState
              icon={<Users size={18} />}
              title="No leads have been discovered yet"
              message={
                campaignId
                  ? "Once this campaign starts scraping, discovered prospects will appear here."
                  : "Start a campaign to discover prospects, or add one manually."
              }
              action={
                <Button variant="primary" onClick={() => setAddOpen(true)}>
                  <Plus size={14} />
                  Add Lead
                </Button>
              }
            />
          )
        ) : (
          <>
            {listWidth >= TABLE_MIN_WIDTH ? (
              mode === "emails" ? (
                <EmailsTable
                  leads={leads}
                  showCampaign={!campaignId}
                  tableWidth={listWidth}
                  selectedIds={selectedIds}
                  pendingActions={pendingActions}
                  onToggleRow={toggleRow}
                  onToggleAll={toggleAll}
                  onOpen={(lead, tab) => setDrawer({ lead, tab: tab ?? "email" })}
                  onAction={runAction}
                />
              ) : (
                <LeadsTable
                  leads={leads}
                  visibleColumns={visibleColumns}
                  tableWidth={listWidth}
                  selectedIds={selectedIds}
                  pendingActions={pendingActions}
                  onToggleRow={toggleRow}
                  onToggleAll={toggleAll}
                  onOpen={(lead, tab) => setDrawer({ lead, tab: tab ?? "overview" })}
                  onAction={runAction}
                />
              )
            ) : (
              <LeadCardList
                leads={leads}
                selectedIds={selectedIds}
                pendingActions={pendingActions}
                onToggleRow={toggleRow}
                onOpen={(lead, tab) => setDrawer({ lead, tab: tab ?? "overview" })}
                onAction={runAction}
              />
            )}
            <LeadsPagination
              page={page}
              pageSize={pageSize}
              total={total}
              onPageChange={setPage}
              onPageSizeChange={setPageSize}
            />
          </>
        )}
      </div>

      <LeadDrawer
        lead={drawer?.lead ?? null}
        initialTab={drawer?.tab ?? "overview"}
        pendingAction={drawer ? (pendingActions[drawer.lead.id] ?? null) : null}
        onAction={runAction}
        onClose={() => setDrawer(null)}
      />

      <AddLeadModal
        open={addOpen}
        onOpenChange={setAddOpen}
        campaignId={campaignId}
        onCreated={() => {
          toast("Lead added");
          load({ silent: true });
        }}
      />

      <ConfirmDialog
        open={Boolean(confirmBlock)}
        onOpenChange={(open) => !open && setConfirmBlock(null)}
        title="Block this lead?"
        destructive
        confirmLabel="Block lead"
        message={
          <>
            <strong className="text-ink">{confirmBlock?.companyName}</strong> will be added to the
            suppression list. Its address and domain will never be emailed again, by this or any other
            campaign.
          </>
        }
        onConfirm={() => {
          const lead = confirmBlock;
          setConfirmBlock(null);
          if (lead) executeAction(lead, "block");
        }}
      />

      <ConfirmDialog
        open={confirmBulkBlock}
        onOpenChange={setConfirmBulkBlock}
        title={`Block ${selectedCount} lead${selectedCount === 1 ? "" : "s"}?`}
        destructive
        loading={bulkBusy}
        confirmLabel={`Block ${selectedCount}`}
        message="Each selected lead will be added to the suppression list. Their addresses and domains will never be emailed again."
        onConfirm={bulkBlock}
      />
    </div>
  );
}
