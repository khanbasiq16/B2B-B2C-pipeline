"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Download, ListPlus, X } from "lucide-react";
import { DashboardShell } from "@/components/layout/DashboardShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ErrorState } from "@/components/ui/EmptyState";
import { Input, Select } from "@/components/ui/Field";
import { Pagination } from "@/components/ui/Pagination";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { AddToCampaignModal } from "@/components/leadDatabase/AddToCampaignModal";
import { LeadProfileDrawer } from "@/components/leadDatabase/LeadProfileDrawer";
import { EmailStatusBadge, locationText, ScoreBadge, sourceLabel } from "@/components/leadDatabase/labels";
import { apiFetch, apiUrl, ApiError } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useAuthGuard } from "@/lib/useAuthGuard";
import type { BusinessLeadRow } from "@/types";

const FILTER_KEYS = ["search", "industry", "country", "city", "source", "jobId", "minScore", "quality", "emailStatus", "hasEmail", "hasPhone", "hasWhatsapp", "hasWebsite", "category", "businessType", "leadStatus", "status", "inCampaign", "excludeDuplicates"] as const;
type Filters = Partial<Record<(typeof FILTER_KEYS)[number], string>>;
const PAGE_SIZE = 50;

export default function LeadsDatabasePage() {
  const ready = useAuthGuard();
  if (!ready) return null;
  return (
    <DashboardShell breadcrumbs={[{ label: "Lead Discovery", href: "/discovery" }, { label: "Leads Database" }]}>
      {/* useSearchParams needs a Suspense boundary on statically rendered pages. */}
      <Suspense fallback={<Skeleton className="h-64" />}>
        <Content />
      </Suspense>
    </DashboardShell>
  );
}

function Content() {
  const router = useRouter();
  const params = useSearchParams();
  const toast = useToast();
  const filters: Filters = useMemo(() => {
    const f: Filters = {};
    for (const k of FILTER_KEYS) {
      const v = params.get(k);
      if (v) f[k] = v;
    }
    return f;
  }, [params]);
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState("newest");
  const [rows, setRows] = useState<BusinessLeadRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [adding, setAdding] = useState(false);
  const [openLead, setOpenLead] = useState<string | null>(params.get("lead"));
  const [search, setSearch] = useState(filters.search ?? "");

  const query = useMemo(() => new URLSearchParams(filters as Record<string, string>).toString(), [filters]);

  const load = useCallback(async () => {
    try {
      const d = await apiFetch<{ leads: BusinessLeadRow[]; total: number }>(`/api/lead-database/leads?${query}&page=${page}&pageSize=${PAGE_SIZE}&sort=${sort}`);
      setRows(d.leads);
      setTotal(d.total);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load leads");
    }
  }, [query, page, sort]);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    setSelected(new Set());
    setAllMatching(false);
    setPage(1);
  }, [query]);

  function setFilter(key: keyof Filters, value: string) {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete("lead");
    router.replace(`/discovery/leads?${next.toString()}`, { scroll: false });
  }

  const pageIds = rows?.map((r) => r.id) ?? [];
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });
  const selectionCount = allMatching ? total : selected.size;

  return (
    <>
      <PageHeader
        title="Leads Database"
        subtitle="Every discovered business, deduplicated and scored. Review, then add the ones you want to a campaign."
        actions={
          <a href={apiUrl(`/api/lead-database/leads/export.csv?${query}`)} className="inline-flex">
            <Button variant="secondary" size="lg" className="h-10">
              <Download size={14} /> Export CSV
            </Button>
          </a>
        }
      />
      {error && <ErrorState message={error} onRetry={load} className="mb-4" />}

      <Card className="mb-4 p-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <form
            className="lg:col-span-2"
            onSubmit={(e) => {
              e.preventDefault();
              setFilter("search", search.trim());
            }}
          >
            <Input placeholder="Search company, domain or email…" value={search} onChange={(e) => setSearch(e.target.value)} onBlur={() => setFilter("search", search.trim())} />
          </form>
          <Input placeholder="Industry" defaultValue={filters.industry} onBlur={(e) => setFilter("industry", e.target.value.trim())} />
          <Input placeholder="Business category" defaultValue={filters.category} onBlur={(e) => setFilter("category", e.target.value.trim())} />
          <Input placeholder="Country (e.g. GB)" defaultValue={filters.country} onBlur={(e) => setFilter("country", e.target.value.trim())} />
          <Input placeholder="City" defaultValue={filters.city} onBlur={(e) => setFilter("city", e.target.value.trim())} />
          <Select value={filters.source ?? ""} onChange={(e) => setFilter("source", e.target.value)}>
            <option value="">All sources</option>
            {["url_list", "overpass", "brave_search"].map((s) => (
              <option key={s} value={s}>
                {sourceLabel(s)}
              </option>
            ))}
          </Select>
          <Select value={filters.minScore ?? ""} onChange={(e) => setFilter("minScore", e.target.value)}>
            <option value="">Any score</option>
            <option value="80">80+ excellent</option>
            <option value="60">60+ good</option>
            <option value="40">40+ average</option>
          </Select>
          <Select value={filters.emailStatus ?? ""} onChange={(e) => setFilter("emailStatus", e.target.value)}>
            <option value="">Any email status</option>
            {["MX_VALID", "DOMAIN_VALID", "SYNTAX_VALID", "UNKNOWN", "INVALID", "DISPOSABLE"].map((s) => (
              <option key={s} value={s}>
                {s.replace(/_/g, " ").toLowerCase()}
              </option>
            ))}
          </Select>
          <Select value={filters.hasEmail ?? ""} onChange={(e) => setFilter("hasEmail", e.target.value)}>
            <option value="">Email: any</option>
            <option value="true">Has email</option>
            <option value="false">No email</option>
          </Select>
          <Select value={filters.hasPhone ?? ""} onChange={(e) => setFilter("hasPhone", e.target.value)}>
            <option value="">Phone: any</option>
            <option value="true">Has phone</option>
            <option value="false">No phone</option>
          </Select>
          <Select value={filters.hasWhatsapp ?? ""} onChange={(e) => setFilter("hasWhatsapp", e.target.value)}>
            <option value="">WhatsApp: any</option>
            <option value="true">WhatsApp available</option>
            <option value="false">No WhatsApp</option>
          </Select>
          <Select value={filters.businessType ?? ""} onChange={(e) => setFilter("businessType", e.target.value)}>
            <option value="">Business type: any</option>
            <option value="CONTRACTOR">Contractor / service provider</option>
            <option value="SUPPLIER">Supplier / distributor</option>
            <option value="MANUFACTURER">Manufacturer / brand</option>
            <option value="RELATED">Related (association, software…)</option>
            <option value="UNRELATED">Unrelated</option>
          </Select>
          {filters.jobId && (
            <Select value={filters.leadStatus ?? ""} onChange={(e) => setFilter("leadStatus", e.target.value)}>
              <option value="">Job status: kept</option>
              <option value="QUALIFIED">Qualified</option>
              <option value="PARTIALLY_ENRICHED">Partially enriched</option>
              <option value="NEEDS_REVIEW">Needs review</option>
              <option value="CONTACT_MISSING">Contact missing</option>
              <option value="CRAWL_FAILED">Crawl failed</option>
              <option value="REJECTED">Rejected</option>
            </Select>
          )}
          <Select value={filters.hasWebsite ?? ""} onChange={(e) => setFilter("hasWebsite", e.target.value)}>
            <option value="">Website: any</option>
            <option value="true">Has website</option>
            <option value="false">No website</option>
          </Select>
          <Select value={filters.inCampaign ?? ""} onChange={(e) => setFilter("inCampaign", e.target.value)}>
            <option value="">Campaign: any</option>
            <option value="false">Not in a campaign</option>
            <option value="true">In a campaign</option>
          </Select>
          <Select value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="newest">Newest first</option>
            <option value="score">Highest score</option>
            <option value="company">Company A–Z</option>
            <option value="oldest">Oldest first</option>
          </Select>
          <label className="flex items-center gap-2 text-md text-ink">
            <input type="checkbox" checked={filters.excludeDuplicates === "true"} onChange={(e) => setFilter("excludeDuplicates", e.target.checked ? "true" : "")} />
            Exclude duplicates
          </label>
        </div>
        {Object.keys(filters).length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {Object.entries(filters).map(([k, v]) => (
              <Badge key={k} tone="neutral">
                {k}: {v}
                <button className="ml-1" aria-label={`Clear ${k}`} onClick={() => setFilter(k as keyof Filters, "")}>
                  <X size={10} />
                </button>
              </Badge>
            ))}
          </div>
        )}
      </Card>

      {selectionCount > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-accent-border bg-accent-soft px-4 py-2.5 text-md">
          <span className="font-medium text-ink">{selectionCount} selected</span>
          {allPageSelected && !allMatching && total > pageIds.length && (
            <button className="text-accent hover:underline" onClick={() => setAllMatching(true)}>
              Select all {total} matching
            </button>
          )}
          <button className="text-ink-muted hover:underline" onClick={() => (setSelected(new Set()), setAllMatching(false))}>
            Clear
          </button>
          <span className="flex-1" />
          <Button variant="primary" onClick={() => setAdding(true)}>
            <ListPlus size={14} /> Add to Campaign
          </Button>
        </div>
      )}

      <Card>
        {!rows ? (
          <div className="p-5">
            <Skeleton className="h-64" />
          </div>
        ) : rows.length === 0 ? (
          <p className="px-5 py-8 text-md text-ink-subtle">No leads match these filters.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1150px] text-left text-base">
              <thead className="text-sm text-ink-subtle">
                <tr className="border-b border-line">
                  <th className="w-10 px-4 py-2">
                    <input
                      type="checkbox"
                      aria-label="Select page"
                      checked={allPageSelected}
                      onChange={() =>
                        setSelected((s) => {
                          const n = new Set(s);
                          if (allPageSelected) pageIds.forEach((id) => n.delete(id));
                          else pageIds.forEach((id) => n.add(id));
                          setAllMatching(false);
                          return n;
                        })
                      }
                    />
                  </th>
                  <th className="px-3 py-2 font-medium">Company</th>
                  <th className="px-3 py-2 font-medium">Email</th>
                  <th className="px-3 py-2 font-medium">Phone</th>
                  <th className="px-3 py-2 font-medium">WhatsApp</th>
                  <th className="px-3 py-2 font-medium">Industry</th>
                  <th className="px-3 py-2 font-medium">Location</th>
                  <th className="px-3 py-2 font-medium">Source</th>
                  <th className="px-3 py-2 font-medium">Score</th>
                  <th className="px-3 py-2 font-medium">Email status</th>
                  <th className="px-3 py-2 font-medium">Discovered</th>
                  <th className="px-4 py-2 font-medium">Campaign</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => (
                  <tr key={r.id} className="cursor-pointer hover:bg-surface-hover" onClick={() => setOpenLead(r.id)}>
                    <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" aria-label={`Select ${r.companyName}`} checked={allMatching || selected.has(r.id)} onChange={() => (setAllMatching(false), toggle(r.id))} />
                    </td>
                    <td className="max-w-[220px] px-3 py-2.5">
                      <span className="block truncate font-medium text-ink">{r.companyName}</span>
                      <span className="block truncate text-sm text-ink-subtle">{r.domain ?? "no website"}</span>
                      {r.duplicateOfId && <Badge tone="warning">duplicate</Badge>}
                      {r.status !== "NEW" && <Badge tone={r.status === "DO_NOT_CONTACT" || r.status === "REJECTED" ? "danger" : "neutral"}>{r.status.toLowerCase().replace(/_/g, " ")}</Badge>}
                    </td>
                    <td className="max-w-[220px] truncate px-3 py-2.5 text-sm">{r.email ?? <span className="text-ink-subtle">—</span>}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-sm">{r.phone ?? <span className="text-ink-subtle">—</span>}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-sm" title={r.whatsappSource ? `Published as a WhatsApp link on ${r.whatsappSource}` : "No WhatsApp link on the business's site"}>
                      {r.whatsapp ? <Badge tone="success">{r.whatsapp}</Badge> : <span className="text-ink-subtle">—</span>}
                    </td>
                    <td className="max-w-[180px] truncate px-3 py-2.5 text-sm" title={[r.businessLabel && `Classified: ${r.businessLabel}`, r.aiCategory && `AI: ${r.aiCategory}`].filter(Boolean).join("\n") || undefined}>{r.businessLabel ?? r.industry ?? r.category ?? r.aiCategory ?? "—"}</td>
                    <td className="max-w-[160px] truncate px-3 py-2.5 text-sm">{locationText(r) || "—"}</td>
                    <td className="px-3 py-2.5 text-sm">{r.sources.map(sourceLabel).join(", ") || "—"}</td>
                    <td className="px-3 py-2.5">
                      <ScoreBadge score={r.leadScore} quality={r.quality} />
                    </td>
                    <td className="px-3 py-2.5">{r.email ? <EmailStatusBadge status={r.emailStatus} /> : <span className="text-ink-subtle">—</span>}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-sm text-ink-subtle">{formatDate(r.firstDiscoveredAt)}</td>
                    <td className="px-4 py-2.5 text-sm">
                      {r.campaignCount > 0 ? (
                        <Badge tone={r.campaignStatus === "CONTACTED" || r.campaignStatus === "REPLIED" ? "success" : r.campaignStatus === "UNSUBSCRIBED" ? "danger" : "info"}>
                          {(r.campaignStatus ?? "added").toLowerCase()} · {r.campaignCount}
                        </Badge>
                      ) : (
                        <span className="text-ink-subtle">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="border-t border-line px-5 py-3">
          <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />
        </div>
      </Card>

      <AddToCampaignModal
        open={adding}
        onOpenChange={setAdding}
        selection={allMatching ? { filter: filters as Record<string, string>, count: total } : { ids: [...selected] }}
        onDone={(r) => {
          toast(`${r.added} lead(s) added to the campaign`);
          setSelected(new Set());
          setAllMatching(false);
          load();
        }}
      />
      <LeadProfileDrawer leadId={openLead} onClose={() => setOpenLead(null)} onChanged={load} />
    </>
  );
}
