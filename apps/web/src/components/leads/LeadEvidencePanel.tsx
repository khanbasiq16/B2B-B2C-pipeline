"use client";

import { useEffect, useState } from "react";
import { Code2, Loader2 } from "lucide-react";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { apiFetch, ApiError } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { AdEvidenceDetail, LeadEvidence } from "@/types";

const SOURCE_LABEL: Record<string, string> = {
  ORGANIC_SEARCH: "Organic",
  GOOGLE_SEARCH_SPONSORED: "Sponsored",
  GOOGLE_LOCAL_PACK: "Local / Map pack",
};

const AD_TONE: Record<string, BadgeTone> = { VERIFIED: "success", UNKNOWN: "warning", UNVERIFIED: "warning", NOT_FOUND: "neutral", INACCESSIBLE: "danger" };
const CRAWL_TONE: Record<string, BadgeTone> = { COMPLETED: "success", RUNNING: "info", BLOCKED_BY_ROBOTS: "warning", FAILED: "danger" };

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-6 last:mb-0">
      <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-ink-subtle">{title}</h3>
      <div className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface-raised">{children}</div>
    </section>
  );
}

function Item({ children }: { children: React.ReactNode }) {
  return <div className="space-y-1 px-3.5 py-2.5 text-base">{children}</div>;
}

function Muted({ children }: { children: React.ReactNode }) {
  return <p className="break-words text-sm text-ink-subtle">{children}</p>;
}

/** Why this lead was discovered, how it was classified, and where each contact detail came from. */
export function LeadEvidencePanel({ leadId }: { leadId: string }) {
  const [data, setData] = useState<LeadEvidence | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inspect, setInspect] = useState<AdEvidenceDetail | null>(null);
  const [loadingAd, setLoadingAd] = useState<string | null>(null);

  useEffect(() => {
    setData(null);
    setError(null);
    apiFetch<LeadEvidence>(`/api/discovery/leads/${leadId}/evidence`)
      .then(setData)
      .catch((err) => setError(err instanceof ApiError ? err.message : "Failed to load discovery details"));
  }, [leadId]);

  async function openAd(id: string) {
    setLoadingAd(id);
    try {
      setInspect(await apiFetch<AdEvidenceDetail>(`/api/discovery/evidence/ads/${id}`));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load evidence");
    } finally {
      setLoadingAd(null);
    }
  }

  if (error) return <p className="text-base text-danger">{error}</p>;
  if (!data) return <Skeleton className="h-40" />;

  const latestCrawl = data.crawls[0];
  const related = (id: string) => data.relatedLeads.find((l) => l.id === id);
  const duplicateOf = data.lead.duplicateOfLeadId ? related(data.lead.duplicateOfLeadId) : null;

  return (
    <>
      {duplicateOf && (
        <div className="mb-5 rounded-lg border border-warning-border bg-warning-soft px-3.5 py-2.5 text-base text-ink">
          Merged as a duplicate of <b>{duplicateOf.companyName}</b> ({duplicateOf.domain ?? "no domain"}) — it won&apos;t be emailed separately.
        </div>
      )}

      <Block title="Discovery sources">
        {data.sources.length === 0 ? (
          <Item>
            <Muted>Not discovered through a Google capture (source: {data.lead.source}).</Muted>
          </Item>
        ) : (
          data.sources.map((s) => (
            <Item key={s.id}>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={s.sourceType === "GOOGLE_SEARCH_SPONSORED" ? "accent" : "neutral"}>{SOURCE_LABEL[s.sourceType] ?? s.sourceType}</Badge>
                <span className="text-ink">#{s.position}</span>
                <span className="text-sm text-ink-subtle">{s.outcome.toLowerCase()}</span>
              </div>
              {s.title && <p className="text-ink">{s.title}</p>}
              <Muted>
                Query &ldquo;{s.query ?? "—"}&rdquo; · captured {formatDateTime(s.capturedAt ?? s.observedAt)}
              </Muted>
              {s.url && <Muted>Result URL: {s.url}</Muted>}
              <Muted>Domain: {s.domain ?? "—"}</Muted>
            </Item>
          ))
        )}
      </Block>

      <Block title="Advertising evidence">
        {data.advertising.length === 0 ? (
          <Item>
            <Muted>No ad observed for this business on captured pages. This does not mean it never advertises.</Muted>
          </Item>
        ) : (
          data.advertising.map((a) => (
            <Item key={a.id}>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={AD_TONE[a.status] ?? "neutral"}>{a.status}</Badge>
                <span className="text-sm text-ink-subtle">{a.verificationMethod}</span>
              </div>
              {a.adHeadline && <p className="text-ink">{a.adHeadline}</p>}
              <Muted>
                Seen {formatDateTime(a.observedAt)} for &ldquo;{a.sourceQuery ?? "—"}&rdquo; — an observation at that time, not proof the ad is running now.
              </Muted>
              {a.hasEvidenceHtml ? (
                <Button size="sm" variant="ghost" onClick={() => openAd(a.id)} disabled={loadingAd === a.id}>
                  {loadingAd === a.id ? <Loader2 size={12} className="animate-spin" /> : <Code2 size={12} />}
                  Inspect captured ad HTML
                </Button>
              ) : (
                <Muted>{a.evidencePurgedAt ? `Raw HTML purged ${formatDateTime(a.evidencePurgedAt)} (retention policy)` : "No raw HTML stored"}</Muted>
              )}
            </Item>
          ))
        )}
      </Block>

      <Block title="Website crawl">
        {!latestCrawl ? (
          <Item>
            <Muted>Not crawled{data.lead.scrapeStatus === "PENDING" ? " yet" : ""}.</Muted>
          </Item>
        ) : (
          <Item>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={CRAWL_TONE[latestCrawl.status] ?? "neutral"}>{latestCrawl.status}</Badge>
              <span className="text-sm text-ink-subtle">
                {latestCrawl.pagesCrawled} page(s) · {formatDateTime(latestCrawl.completedAt ?? latestCrawl.startedAt)}
              </span>
            </div>
            {latestCrawl.error && <p className="text-sm text-danger">{latestCrawl.error}</p>}
            {latestCrawl.pages && (
              <ul className="mt-1 space-y-0.5">
                {latestCrawl.pages.map((p) => (
                  <li key={p.url} className="break-all text-sm text-ink-subtle">
                    {p.status ?? "—"} · {p.kind} · {p.url}
                    {p.error ? ` (${p.error})` : ""}
                  </li>
                ))}
              </ul>
            )}
          </Item>
        )}
      </Block>

      <Block title="Extracted contacts">
        {data.contacts.length === 0 ? (
          <Item>
            <Muted>No public email, phone or social profile found.</Muted>
          </Item>
        ) : (
          data.contacts.map((c) => (
            <Item key={c.id}>
              <div className="flex flex-wrap items-center gap-2">
                <Badge>{c.type}</Badge>
                <span className="break-all text-ink">{c.type === "PHONE" ? `${c.normalized} (${c.value})` : c.value}</span>
              </div>
              <Muted>
                {c.extractionMethod} · {c.verificationStatus.toLowerCase()} · {c.sourcePage ?? "—"}
              </Muted>
            </Item>
          ))
        )}
      </Block>

      {data.identityMatches.length > 0 && (
        <Block title="Possible duplicates">
          {data.identityMatches.map((m) => {
            const otherId = m.leadId === leadId ? m.matchedLeadId : m.leadId;
            const other = related(otherId);
            return (
              <Item key={m.id}>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={m.decision === "MERGED" ? "warning" : "info"}>{m.decision}</Badge>
                  <span className="text-ink">{other?.companyName ?? otherId}</span>
                  <span className="text-sm text-ink-subtle">score {m.score}</span>
                </div>
                <Muted>{m.signals.map((s) => `${s.signal}: ${s.value}`).join(" · ")}</Muted>
              </Item>
            );
          })}
        </Block>
      )}

      <Modal
        open={inspect !== null}
        onOpenChange={(open) => !open && setInspect(null)}
        title="Captured ad evidence"
        description={inspect ? `${inspect.status} · ${inspect.verificationMethod} · ${formatDateTime(inspect.observedAt)}` : undefined}
        className="max-w-[720px]"
      >
        {/* Shown as escaped text only — never rendered as HTML. */}
        <pre className="scroll-thin max-h-[60vh] overflow-auto whitespace-pre-wrap break-all rounded-md border border-line bg-surface-raised p-3 font-mono text-xs text-ink-muted">
          {inspect?.evidenceHtml ?? "No HTML stored."}
        </pre>
      </Modal>
    </>
  );
}
