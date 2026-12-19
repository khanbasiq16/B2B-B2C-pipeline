"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Drawer } from "@/components/ui/Drawer";
import { Select } from "@/components/ui/Field";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { BusinessLeadDetail } from "@/types";
import { EmailStatusBadge, locationText, ScoreBadge, sourceLabel } from "./labels";

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-5">
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-subtle">{title}</h3>
      <div className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface-raised">{children}</div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3 px-3.5 py-2 text-base">
      <span className="w-[120px] shrink-0 text-ink-muted">{label}</span>
      <span className="min-w-0 flex-1 break-words text-ink">{children ?? <span className="text-ink-subtle">—</span>}</span>
    </div>
  );
}

/** Everything known about one Lead Database record, with provenance for every fact. */
export function LeadProfileDrawer({ leadId, onClose, onChanged }: { leadId: string | null; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const [data, setData] = useState<BusinessLeadDetail | null>(null);

  useEffect(() => {
    if (!leadId) return;
    setData(null);
    apiFetch<BusinessLeadDetail>(`/api/lead-database/leads/${leadId}`)
      .then(setData)
      .catch((err) => toast(err instanceof ApiError ? err.message : "Failed to load lead", "error"));
  }, [leadId, toast]);

  async function setStatus(status: string) {
    if (!leadId) return;
    try {
      await apiFetch(`/api/lead-database/leads/${leadId}`, { method: "PATCH", body: JSON.stringify({ status }) });
      setData((d) => (d ? { ...d, lead: { ...d.lead, status: status as any } } : d));
      onChanged();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to update status", "error");
    }
  }

  const l = data?.lead;
  return (
    <Drawer open={Boolean(leadId)} onOpenChange={(o) => !o && onClose()} title={l?.companyName ?? "Lead"} description={l?.domain ?? undefined} className="max-w-[560px]">
      {!data || !l ? (
        <Skeleton className="h-64" />
      ) : (
        <div>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <ScoreBadge score={l.leadScore} quality={l.quality} />
            <Badge tone="neutral">confidence {l.confidence ?? "—"}</Badge>
            {l.duplicateOfId && <Badge tone="warning">duplicate</Badge>}
            <span className="flex-1" />
            <Select value={l.status} onChange={(e) => setStatus(e.target.value)} className="h-8 w-auto">
              <option value="NEW">New</option>
              <option value="REVIEWED">Reviewed</option>
              <option value="REJECTED">Rejected</option>
              <option value="DO_NOT_CONTACT">Do not contact</option>
            </Select>
          </div>

          <Block title="Business">
            <Row label="Website">
              {l.website && (
                <a href={l.website} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">
                  {l.domain} <ExternalLink size={11} />
                </a>
              )}
            </Row>
            <Row label="Email">
              {l.email && (
                <span className="flex flex-wrap items-center gap-2">
                  {l.email} <EmailStatusBadge status={l.emailStatus} />
                  {l.emailType && <Badge tone="neutral">{l.emailType.toLowerCase()}</Badge>}
                </span>
              )}
            </Row>
            <Row label="Phone">{l.phone ? `${l.phone}${l.phoneRaw && l.phoneRaw !== l.phone ? ` (shown as ${l.phoneRaw})` : ""}` : l.phoneRaw ? `${l.phoneRaw} (not normalized — country unknown)` : null}</Row>
            <Row label="Address">{[l.address, l.postalCode].filter(Boolean).join(", ") || null}</Row>
            <Row label="Location">{locationText(l) || null}</Row>
            <Row label="Industry">{[l.industry, l.category].filter(Boolean).join(" · ") || null}</Row>
            <Row label="Description">{l.description}</Row>
            <Row label="Contact page">{l.contactPageUrl}</Row>
            <Row label="About page">{l.aboutPageUrl}</Row>
            <Row label="Social">
              {Object.entries(l.social ?? {}).length > 0
                ? Object.entries(l.social).map(([k, v]) => (
                    <a key={k} href={v} target="_blank" rel="noreferrer" className="mr-3 text-accent hover:underline">
                      {k}
                    </a>
                  ))
                : null}
            </Row>
            <Row label="Discovered">{formatDateTime(l.firstDiscoveredAt)}</Row>
            <Row label="Last verified">{l.lastVerifiedAt ? formatDateTime(l.lastVerifiedAt) : "not verified on the business's own site yet"}</Row>
          </Block>

          {l.scoreBreakdown && (
            <Block title="Score breakdown">
              {Object.entries(l.scoreBreakdown).map(([k, v]) => (
                <Row key={k} label={k}>
                  {v}
                </Row>
              ))}
            </Block>
          )}

          <Block title="Contact evidence">
            {data.contacts.length === 0 ? (
              <Row label="—">No contact details extracted.</Row>
            ) : (
              data.contacts.map((c) => (
                <div key={c.id} className="space-y-0.5 px-3.5 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="neutral">{c.type}</Badge>
                    <span className="break-all text-ink">{c.type === "PHONE" || c.type === "WHATSAPP" ? c.normalized : c.value}</span>
                    {c.type === "WHATSAPP" && <Badge tone="success">published WhatsApp link</Badge>}
                    {c.type === "EMAIL" && <EmailStatusBadge status={c.verificationStatus} />}
                  </div>
                  <p className="break-all text-xs text-ink-subtle">
                    {c.extractionMethod}
                    {c.contactType ? ` · ${c.contactType.toLowerCase()}` : ""} · {c.sourcePage ?? "—"}
                  </p>
                </div>
              ))
            )}
          </Block>

          <Block title="Discovery history">
            {data.sources.map((s) => (
              <div key={s.id} className="px-3.5 py-2 text-sm">
                <span className="font-medium text-ink">{sourceLabel(s.sourceId)}</span> · {s.outcome.toLowerCase()}
                {s.matchScore !== null && ` (match ${s.matchScore})`} ·{" "}
                <Link href={`/discovery/jobs/${s.jobId}`} className="text-accent hover:underline">
                  {s.jobName ?? "job"}
                </Link>{" "}
                · {formatDateTime(s.createdAt)}
                {s.sourceUrl && <span className="block break-all text-xs text-ink-subtle">{s.sourceUrl}</span>}
              </div>
            ))}
            {data.sources.some((s) => s.sourceId === "overpass") && <div className="px-3.5 py-2 text-xs text-ink-subtle">Data © OpenStreetMap contributors, ODbL.</div>}
          </Block>

          <Block title="Website crawls">
            {data.crawls.length === 0 ? (
              <Row label="—">{l.crawlStatus === "PENDING" ? "Waiting to be crawled." : (l.crawlError ?? "Not crawled.")}</Row>
            ) : (
              data.crawls.map((c) => (
                <div key={c.id} className="px-3.5 py-2 text-sm">
                  <span className="font-medium text-ink">{c.status}</span> · {c.pagesCrawled} page(s) · {formatDateTime(c.completedAt ?? c.startedAt)}
                  {c.error && <span className="block text-danger">{c.error}</span>}
                  {c.pages?.map((p) => (
                    <span key={p.url} className="block break-all text-xs text-ink-subtle">
                      {p.status ?? "—"} · {p.kind} · {p.url}
                      {p.error ? ` (${p.error})` : ""}
                    </span>
                  ))}
                </div>
              ))
            )}
          </Block>

          {(data.matches.length > 0 || l.duplicateOfId) && (
            <Block title="Duplicates">
              {data.matches.map((m) => {
                const otherId = m.businessLeadId === l.id ? m.matchedBusinessLeadId : m.businessLeadId;
                const other = data.related.find((r) => r.id === otherId);
                return (
                  <div key={m.id} className="px-3.5 py-2 text-sm">
                    <Badge tone={m.decision === "MERGED" ? "warning" : "info"}>{m.decision}</Badge> {other?.companyName ?? otherId} · score {m.score}
                    <span className="block text-xs text-ink-subtle">{m.signals.map((s) => `${s.signal}: ${s.value}`).join(" · ")}</span>
                  </div>
                );
              })}
            </Block>
          )}

          <Block title="Campaigns">
            {data.campaigns.length === 0 ? (
              <Row label="—">Not in any campaign.</Row>
            ) : (
              data.campaigns.map((c) => (
                <div key={c.leadId} className="flex flex-wrap items-center gap-2 px-3.5 py-2 text-sm">
                  <Link href={`/campaigns/${c.campaignId}`} className="font-medium text-accent hover:underline">
                    {c.campaignName}
                  </Link>
                  <Badge tone="neutral">{c.campaignStatus}</Badge>
                  <Badge tone={c.testMode ? "warning" : "danger"}>{c.testMode ? "TEST" : "LIVE"}</Badge>
                  <span className="text-ink-subtle">email {c.emailStatus.toLowerCase()}</span>
                </div>
              ))
            )}
          </Block>
        </div>
      )}
    </Drawer>
  );
}
