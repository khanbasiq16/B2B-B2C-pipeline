"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Check, Loader2, Mail, MessageCircle, Pencil, RefreshCw, Send, Sparkles, X } from "lucide-react";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/Card";
import { ErrorState } from "@/components/ui/EmptyState";
import { Input, Select, Textarea } from "@/components/ui/Field";
import { ConfirmDialog } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import type { Campaign, EmailReviewItem, OutreachStats, WhatsAppEligibilityRow, WhatsAppReviewItem } from "@/types";

const WA_TONE: Record<string, BadgeTone> = {
  GENERATED: "accent",
  APPROVED: "info",
  REJECTED: "neutral",
  QUEUED: "info",
  SENDING: "info",
  SENT: "success",
  DELIVERED: "success",
  READ: "success",
  TEST_SENT: "warning",
  FAILED: "danger",
  OPTED_OUT: "danger",
};
const CONSENT_TONE: Record<string, BadgeTone> = { OPTED_IN: "success", OPTED_OUT: "danger", UNKNOWN: "neutral" };

function Stat({ label, value, hint }: { label: string; value: number | undefined; hint?: string }) {
  return (
    <div className="rounded-lg border border-line px-3 py-2.5" title={hint}>
      <p className="text-sm text-ink-subtle">{label}</p>
      <p className="tabular text-xl font-semibold text-ink">{value ?? "—"}</p>
    </div>
  );
}

function apiError(err: unknown, fallback: string) {
  return err instanceof ApiError ? err.message : fallback;
}

export function OutreachPanel({ campaign }: { campaign: Campaign }) {
  const toast = useToast();
  const id = campaign.id;
  const hasEmail = campaign.channel !== "WHATSAPP";
  const hasWa = campaign.channel !== "EMAIL";
  const [stats, setStats] = useState<OutreachStats | null>(null);
  const [channel, setChannel] = useState<"EMAIL" | "WHATSAPP">(hasEmail ? "EMAIL" : "WHATSAPP");
  const [status, setStatus] = useState("PENDING");
  const [items, setItems] = useState<{ email: EmailReviewItem[]; whatsapp: WhatsAppReviewItem[] }>({ email: [], whatsapp: [] });
  const [eligibility, setEligibility] = useState<WhatsAppEligibilityRow[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ key: string; subject: string; body: string } | null>(null);
  const [confirmSend, setConfirmSend] = useState(false);

  const load = useCallback(async () => {
    try {
      const q = new URLSearchParams({ channel, limit: "100" });
      if (status) q.set("status", status);
      const [s, r] = await Promise.all([
        apiFetch<OutreachStats>(`/api/campaigns/${id}/outreach/stats`),
        apiFetch<{ email: EmailReviewItem[]; whatsapp: WhatsAppReviewItem[] }>(`/api/campaigns/${id}/outreach/review?${q}`),
      ]);
      setStats(s);
      setItems(r);
      if (hasWa) setEligibility((await apiFetch<{ leads: WhatsAppEligibilityRow[] }>(`/api/campaigns/${id}/outreach/whatsapp/eligibility`)).leads);
      setError(null);
    } catch (err) {
      setError(apiError(err, "Failed to load outreach"));
    }
  }, [id, channel, status, hasWa]);

  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => setSelected(new Set()), [channel, status]);

  const rows = channel === "EMAIL" ? items.email.map((e) => ({ key: e.leadId, email: e, wa: null as WhatsAppReviewItem | null })) : items.whatsapp.map((w) => ({ key: w.id, email: null as EmailReviewItem | null, wa: w }));

  async function review(action: "approve" | "reject", keys: string[], allPending = false) {
    setBusy(action);
    try {
      const body = allPending ? { action, allPending: true } : channel === "EMAIL" ? { action, email: keys } : { action, whatsapp: keys };
      const r = await apiFetch<{ email: { updated: number; queued: number }; whatsapp: { updated: number } }>(`/api/campaigns/${id}/outreach/review`, { method: "POST", body: JSON.stringify(body) });
      toast(`${action === "approve" ? "Approved" : "Rejected"} ${r.email.updated + r.whatsapp.updated} message(s)${r.email.queued ? `; ${r.email.queued} email(s) queued to send` : ""}`);
      setSelected(new Set());
      await load();
    } catch (err) {
      toast(apiError(err, "Review failed"), "error");
    } finally {
      setBusy(null);
    }
  }

  async function regenerate(leadId: string) {
    setBusy(`regen-${leadId}`);
    try {
      await apiFetch(`/api/campaigns/${id}/outreach/regenerate`, { method: "POST", body: JSON.stringify({ channel, leadId }) });
      toast(channel === "EMAIL" ? "Regenerating — the new email appears shortly" : "New draft generated");
      await load();
    } catch (err) {
      toast(apiError(err, "Regeneration failed"), "error");
    } finally {
      setBusy(null);
    }
  }

  async function saveEdit() {
    if (!editing) return;
    setBusy("edit");
    try {
      if (channel === "EMAIL") {
        await apiFetch(`/api/campaigns/${id}/outreach/email/${editing.key}`, { method: "PATCH", body: JSON.stringify({ subject: editing.subject, body: editing.body }) });
      } else {
        await apiFetch(`/api/campaigns/${id}/outreach/whatsapp/${editing.key}`, { method: "PATCH", body: JSON.stringify({ body: editing.body }) });
      }
      toast("Saved — approve it again to send");
      setEditing(null);
      await load();
    } catch (err) {
      toast(apiError(err, "Save failed"), "error");
    } finally {
      setBusy(null);
    }
  }

  async function generateWa() {
    setBusy("gen");
    try {
      const r = await apiFetch<{ queued: number }>(`/api/campaigns/${id}/outreach/whatsapp/generate`, { method: "POST", body: "{}" });
      toast(`Generating ${r.queued} WhatsApp draft(s). Nothing is sent until you approve and queue them.`);
    } catch (err) {
      toast(apiError(err, "Failed to start generation"), "error");
    } finally {
      setBusy(null);
    }
  }

  async function queueWa() {
    setBusy("send");
    try {
      const r = await apiFetch<{ queued: number; blocked: { reason: string }[]; testMode: boolean; accountStatus: string }>(`/api/campaigns/${id}/outreach/whatsapp/send`, {
        method: "POST",
        body: JSON.stringify({ confirm: true }),
      });
      toast(
        `${r.queued} queued${r.testMode ? " (TEST mode: simulated, nothing is sent)" : ""}; ${r.blocked.length} blocked (no consent / opted out)${
          r.accountStatus !== "CONNECTED" ? ` — the account is ${r.accountStatus.toLowerCase()}, messages wait until it connects` : ""
        }`
      );
      await load();
    } catch (err) {
      toast(apiError(err, "Failed to queue"), "error");
    } finally {
      setBusy(null);
      setConfirmSend(false);
    }
  }

  const s = stats?.stats;
  const toggle = (key: string) => setSelected((cur) => {
    const next = new Set(cur);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });

  return (
    <div className="space-y-5">
      {error && <ErrorState message={error} onRetry={load} />}

      <div className="grid gap-5 lg:grid-cols-2">
        {hasEmail && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Mail size={15} /> Email
              </CardTitle>
              {stats?.requireApproval && <Badge tone="info">approval required</Badge>}
            </CardHeader>
            <CardBody className="grid grid-cols-3 gap-2">
              <Stat label="Generated" value={s?.email.generated} />
              <Stat label="Awaiting review" value={s?.email.pendingReview} />
              <Stat label="Approved" value={s?.email.approved} />
              <Stat label="Sent" value={s?.email.sent} hint="Accepted by the SMTP server" />
              <Stat label="Failed" value={s?.email.failed} />
              <Stat label="Replied" value={s?.email.replied} />
            </CardBody>
          </Card>
        )}
        {hasWa && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <MessageCircle size={15} /> WhatsApp
              </CardTitle>
              {campaign.testMode && <Badge tone="warning">TEST mode: simulated</Badge>}
            </CardHeader>
            <CardBody className="grid grid-cols-3 gap-2">
              <Stat label="Drafts" value={s?.whatsapp.generated} />
              <Stat label="Awaiting review" value={s?.whatsapp.pendingReview} />
              <Stat label="Queued" value={s?.whatsapp.queued} />
              <Stat label="Sent (accepted)" value={s?.whatsapp.sent} hint="Accepted by WhatsApp — not yet a delivery confirmation" />
              <Stat label="Delivered" value={s?.whatsapp.delivered} hint="Only from WhatsApp delivery receipts" />
              <Stat label="Read" value={s?.whatsapp.read} />
              <Stat label="Failed" value={s?.whatsapp.failed} />
              <Stat label="Opted out" value={s?.whatsapp.optedOut} />
              <Stat label="Replies" value={s?.whatsapp.replied} />
            </CardBody>
          </Card>
        )}
      </div>

      {hasWa && (
        <Card>
          <CardHeader>
            <CardTitle>WhatsApp recipients</CardTitle>
            <div className="ml-auto flex flex-wrap gap-2">
              <Button size="sm" variant="ghost" onClick={generateWa} disabled={busy !== null}>
                {busy === "gen" ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />} Generate drafts
              </Button>
              <Button size="sm" variant="primary" onClick={() => setConfirmSend(true)} disabled={busy !== null || !s?.whatsapp.approved}>
                <Send size={12} /> Queue {s?.whatsapp.approved ?? 0} approved
              </Button>
            </div>
          </CardHeader>
          <CardBody className="space-y-3">
            {!campaign.whatsappAccountId && <p className="text-md text-warning">Pick a WhatsApp account for this campaign (Edit campaign) before queueing.</p>}
            <p className="text-sm text-ink-subtle">
              Only numbers the business published as a WhatsApp link are listed, and only those with a recorded opt-in can be messaged. Record consent on the{" "}
              <Link href="/whatsapp" className="text-accent hover:underline">
                WhatsApp Integration
              </Link>{" "}
              page.
            </p>
            {eligibility && eligibility.length > 0 && (
              <div className="max-h-64 overflow-y-auto rounded-lg border border-line">
                <table className="w-full text-md">
                  <thead className="bg-surface-raised text-left text-sm text-ink-subtle">
                    <tr>
                      <th className="px-3 py-2">Business</th>
                      <th className="px-3 py-2">WhatsApp</th>
                      <th className="px-3 py-2">Consent</th>
                      <th className="px-3 py-2">Note</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {eligibility.map((r) => (
                      <tr key={r.leadId}>
                        <td className="px-3 py-2 text-ink">{r.companyName}</td>
                        <td className="px-3 py-2 font-mono text-sm">{r.whatsapp ?? "—"}</td>
                        <td className="px-3 py-2">{r.consent ? <Badge tone={CONSENT_TONE[r.consent]}>{r.consent.replace("_", " ").toLowerCase()}</Badge> : "—"}</td>
                        <td className="px-3 py-2 text-sm text-ink-subtle">{r.eligible ? "eligible" : r.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardBody>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Review</CardTitle>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {hasEmail && hasWa && (
              <Select value={channel} onChange={(e) => setChannel(e.target.value as "EMAIL" | "WHATSAPP")} className="h-8 w-36">
                <option value="EMAIL">Email</option>
                <option value="WHATSAPP">WhatsApp</option>
              </Select>
            )}
            <Select value={status} onChange={(e) => setStatus(e.target.value)} className="h-8 w-40">
              <option value="PENDING">Awaiting review</option>
              <option value="APPROVED">Approved</option>
              <option value="REJECTED">Rejected</option>
              {channel === "WHATSAPP" && (
                <>
                  <option value="QUEUED">Queued</option>
                  <option value="SENT">Sent</option>
                  <option value="DELIVERED">Delivered</option>
                  <option value="FAILED">Failed</option>
                  <option value="TEST_SENT">Test sent</option>
                </>
              )}
              <option value="">All</option>
            </Select>
            <Button size="sm" variant="ghost" onClick={load}>
              <RefreshCw size={12} />
            </Button>
          </div>
        </CardHeader>
        {rows.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-2.5 text-sm">
            <label className="flex items-center gap-2 text-ink-muted">
              <input type="checkbox" checked={selected.size === rows.length} onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.key)) : new Set())} />
              {selected.size ? `${selected.size} selected` : "Select all"}
            </label>
            <Button size="sm" variant="primary" disabled={!selected.size || busy !== null} onClick={() => review("approve", [...selected])}>
              <Check size={12} /> Approve
            </Button>
            <Button size="sm" variant="danger-ghost" disabled={!selected.size || busy !== null} onClick={() => review("reject", [...selected])}>
              <X size={12} /> Reject
            </Button>
            {status === "PENDING" && (
              <Button size="sm" variant="ghost" className="ml-auto" disabled={busy !== null} onClick={() => review("approve", [], true)}>
                Approve all awaiting review
              </Button>
            )}
          </div>
        )}
        {rows.length === 0 ? (
          <CardBody className="text-md text-ink-subtle">
            Nothing here. {channel === "EMAIL" ? "Emails appear after the campaign generates them." : "Generate drafts for leads with a published WhatsApp number."}
          </CardBody>
        ) : (
          <ul className="divide-y divide-line">
            {rows.map(({ key, email, wa }) => {
              const isEditing = editing?.key === key;
              const statusLabel = email ? (email.review ?? email.emailStatus) : wa!.status;
              return (
                <li key={key} className="flex gap-3 px-5 py-4">
                  <input type="checkbox" className="mt-1" checked={selected.has(key)} onChange={() => toggle(key)} />
                  <div className="min-w-0 flex-1 space-y-2">
                    <p className="flex flex-wrap items-center gap-2 text-md font-medium text-ink">
                      {email?.companyName ?? wa?.companyName}
                      <span className="font-mono text-sm font-normal text-ink-subtle">{email?.email ?? wa?.recipient}</span>
                      <Badge tone={wa ? (WA_TONE[statusLabel] ?? "neutral") : statusLabel === "APPROVED" ? "success" : statusLabel === "REJECTED" ? "neutral" : "accent"}>
                        {statusLabel.replace("_", " ").toLowerCase()}
                      </Badge>
                      {wa && <Badge tone={CONSENT_TONE[wa.consent]}>consent: {wa.consent.replace("_", " ").toLowerCase()}</Badge>}
                      {wa?.edited && <Badge tone="neutral">edited</Badge>}
                    </p>
                    {isEditing ? (
                      <div className="space-y-2">
                        {email && <Input value={editing.subject} onChange={(e) => setEditing({ ...editing, subject: e.target.value })} />}
                        <Textarea rows={email ? 8 : 4} value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
                        {wa && <p className="text-xs text-ink-subtle">{editing.body.length} / 1000 characters</p>}
                        <div className="flex gap-2">
                          <Button size="sm" variant="primary" onClick={saveEdit} disabled={busy === "edit"}>
                            Save
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                            Cancel
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-line bg-surface-raised p-3 text-md text-ink">
                        {email && <p className="mb-1.5 font-medium">{email.subject}</p>}
                        <p className="whitespace-pre-wrap text-ink-muted">{email?.body ?? wa?.body}</p>
                      </div>
                    )}
                    {(email?.lastError || wa?.error) && <p className="text-sm text-danger">{email?.lastError ?? wa?.error}</p>}
                    {!isEditing && (
                      <div className="flex flex-wrap gap-1">
                        <Button size="sm" variant="ghost" onClick={() => review("approve", [key])} disabled={busy !== null}>
                          <Check size={12} /> Approve
                        </Button>
                        <Button size="sm" variant="danger-ghost" onClick={() => review("reject", [key])} disabled={busy !== null}>
                          <X size={12} /> Reject
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditing({ key, subject: email?.subject ?? "", body: email?.body ?? wa?.body ?? "" })}>
                          <Pencil size={12} /> Edit
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => regenerate(email?.leadId ?? wa!.leadId)} disabled={busy !== null}>
                          {busy === `regen-${email?.leadId ?? wa?.leadId}` ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />} Regenerate
                        </Button>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <ConfirmDialog
        open={confirmSend}
        onOpenChange={setConfirmSend}
        title="Queue approved WhatsApp messages"
        message={
          campaign.testMode
            ? `TEST mode: ${s?.whatsapp.approved ?? 0} approved message(s) will be simulated — nothing is sent to WhatsApp.`
            : `${s?.whatsapp.approved ?? 0} approved message(s) will be sent from the campaign's WhatsApp account, at most a few per minute. Numbers without a recorded opt-in are skipped.`
        }
        confirmLabel={campaign.testMode ? "Simulate" : "Queue messages"}
        onConfirm={queueWa}
      />
    </div>
  );
}
