"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Gauge, Link2, PlayCircle, Loader2, LogOut, MessageCircle, Plug, Plus, RefreshCw, ShieldCheck, Trash2, Unplug } from "lucide-react";
import { DashboardShell } from "@/components/layout/DashboardShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/Card";
import { ErrorState } from "@/components/ui/EmptyState";
import { Field, Input, Select, Textarea } from "@/components/ui/Field";
import { ConfirmDialog } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useAuthGuard } from "@/lib/useAuthGuard";
import type { ConsentState, WhatsAppAccount, WhatsAppGuardrailSettings, WhatsAppStatus } from "@/types";

const STATUS: Record<WhatsAppStatus, { tone: BadgeTone; label: string }> = {
  DISCONNECTED: { tone: "neutral", label: "Disconnected" },
  CONNECTING: { tone: "info", label: "Connecting" },
  QR_READY: { tone: "accent", label: "Scan QR code" },
  CONNECTED: { tone: "success", label: "Connected" },
  RECONNECTING: { tone: "warning", label: "Reconnecting" },
  LOGGED_OUT: { tone: "neutral", label: "Logged out" },
  ERROR: { tone: "danger", label: "Error" },
};

interface Runtime {
  enabled: boolean;
  baileysAllowed: boolean;
  encryptionConfigured: boolean;
  sendPerMinute: number;
  maxPerDay: number;
  guardrails?: WhatsAppGuardrailSettings;
}

export default function WhatsAppPage() {
  const ready = useAuthGuard();
  if (!ready) return null;
  return (
    <DashboardShell breadcrumbs={[{ label: "WhatsApp Integration" }]}>
      <WhatsAppContent />
    </DashboardShell>
  );
}

function WhatsAppContent() {
  const toast = useToast();
  const [accounts, setAccounts] = useState<WhatsAppAccount[] | null>(null);
  const [runtime, setRuntime] = useState<Runtime | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ account: WhatsAppAccount; action: "remove-session" | "delete" } | null>(null);

  const load = useCallback(async () => {
    try {
      const [a, r] = await Promise.all([apiFetch<{ accounts: WhatsAppAccount[] }>("/api/whatsapp/accounts"), apiFetch<Runtime>("/api/whatsapp/status")]);
      setAccounts(a.accounts);
      setRuntime(r);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load WhatsApp accounts");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Poll while something is changing (connecting, waiting for a scan, reconnecting).
  const transient = accounts?.some((a) => ["CONNECTING", "QR_READY", "RECONNECTING"].includes(a.status));
  useEffect(() => {
    const t = setInterval(load, transient ? 2000 : 10000);
    return () => clearInterval(t);
  }, [load, transient]);

  async function act(a: WhatsAppAccount, action: "connect" | "reconnect" | "disconnect" | "remove-session" | "resume-sending" | "delete") {
    setBusy(a.id);
    try {
      if (action === "delete") await apiFetch(`/api/whatsapp/accounts/${a.id}`, { method: "DELETE" });
      else await apiFetch(`/api/whatsapp/accounts/${a.id}/${action}`, { method: "POST", body: "{}" });
      toast(
        action === "connect"
          ? "Connecting… a QR code appears here in a few seconds (the worker must be running)."
          : action === "remove-session"
            ? "Session removed: the device is logged out and its keys are deleted."
            : action === "delete"
              ? "Account deleted"
              : action === "resume-sending"
                ? "Sending resumed for this account"
              : `${action[0].toUpperCase()}${action.slice(1)} requested`
      );
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Action failed", "error");
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  }

  return (
    <>
      <PageHeader
        title="WhatsApp Integration"
        subtitle="Optional. Connect a WhatsApp number to send reviewed, approved messages to contacts who agreed to hear from you."
      />
      {error && <ErrorState message={error} onRetry={load} className="mb-4" />}

      <Card className="mb-5 border-warning-border">
        <CardBody className="flex gap-3 text-md text-ink-muted">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-warning" />
          <div className="space-y-1.5">
            <p>
              <strong className="text-ink">Baileys</strong> links a WhatsApp number like WhatsApp Web. It is an unofficial library: WhatsApp can restrict or ban numbers that
              send unwanted messages. For production, the <strong className="text-ink">WhatsApp Business Cloud API</strong> (official, template messages) is the supported option.
            </p>
            <p>
              Messages only go to numbers with a recorded opt-in, after you approve each draft. A phone number found on a website is not consent, and is never assumed to be on
              WhatsApp. Replies like <code>STOP</code> opt the number out automatically.
            </p>
            {runtime?.guardrails && <GuardrailSummary g={runtime.guardrails} />}
            <p className="text-sm">
              These rules lower the risk; they cannot guarantee a number is never restricted. There are no tricks to hide automation (that breaks WhatsApp&apos;s terms and
              tends to get numbers banned faster).
            </p>
          </div>
        </CardBody>
      </Card>

      {runtime && !runtime.encryptionConfigured && (
        <ErrorState message="AI_CONFIG_ENCRYPTION_KEY is not set: WhatsApp sessions can't be stored (they are only ever stored encrypted)." className="mb-4" />
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>Accounts</CardTitle>
              {runtime && (
                <span className="ml-auto text-sm text-ink-subtle">
                  Limit: {runtime.sendPerMinute}/min · {runtime.maxPerDay}/day per account
                </span>
              )}
            </CardHeader>
            {!accounts ? (
              <CardBody>
                <Skeleton className="h-20" />
              </CardBody>
            ) : accounts.length === 0 ? (
              <CardBody className="text-md text-ink-subtle">No WhatsApp account yet. Add one on the right.</CardBody>
            ) : (
              <ul className="divide-y divide-line">
                {accounts.map((a) => (
                  <AccountRow key={a.id} account={a} busy={busy === a.id} onAction={(action) => (action === "remove-session" || action === "delete" ? setConfirm({ account: a, action }) : act(a, action))} />
                ))}
              </ul>
            )}
          </Card>
          <ConsentCard />
        </div>
        <AddAccountCard runtime={runtime} onCreated={load} />
      </div>

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm?.action === "delete" ? "Delete WhatsApp account" : "Remove session"}
        message={
          confirm?.action === "delete"
            ? `"${confirm?.account.label}" and its stored session will be deleted. Campaigns using it can't send WhatsApp messages until you pick another account.`
            : `The linked device is logged out and every stored session key for "${confirm?.account.label}" is deleted. You'll need to scan a new QR code to connect again.`
        }
        confirmLabel={confirm?.action === "delete" ? "Delete" : "Remove session"}
        destructive
        onConfirm={() => confirm && act(confirm.account, confirm.action)}
      />
    </>
  );
}

function AccountRow({ account: a, busy, onAction }: { account: WhatsAppAccount; busy: boolean; onAction: (a: "connect" | "reconnect" | "disconnect" | "remove-session" | "resume-sending" | "delete") => void }) {
  const s = STATUS[a.status] ?? STATUS.ERROR;
  const live = ["CONNECTING", "QR_READY", "RECONNECTING"].includes(a.status);
  return (
    <li className="space-y-3 px-5 py-4">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface-raised text-ink-subtle">
          <MessageCircle size={15} />
        </span>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <p className="truncate text-md font-medium text-ink">{a.label}</p>
            <Badge tone={s.tone} dot pulse={live}>
              {s.label}
            </Badge>
            <Badge tone="neutral">{a.provider === "BAILEYS" ? "Baileys (linked device)" : "Cloud API"}</Badge>
            {a.status === "CONNECTED" && (
              <Badge tone={a.sessionHealthy ? "success" : "warning"}>{a.sessionHealthy ? "Session healthy" : "No worker holds the session"}</Badge>
            )}
          </div>
          <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
            <div className="flex gap-1.5">
              <dt className="text-ink-subtle">Number</dt>
              <dd className={a.phoneNumber ? "font-mono text-ink" : "text-ink-muted"}>{a.phoneNumber ?? "shown after connecting"}</dd>
            </div>
            <div className="flex gap-1.5">
              <dt className="text-ink-subtle">Last connected</dt>
              <dd className="text-ink-muted">{a.lastConnectedAt ? formatDateTime(a.lastConnectedAt) : "never"}</dd>
            </div>
            {a.lastDisconnectedAt && (
              <div className="flex gap-1.5">
                <dt className="text-ink-subtle">Last disconnected</dt>
                <dd className="text-ink-muted">{formatDateTime(a.lastDisconnectedAt)}</dd>
              </div>
            )}
          </dl>
          {a.lastError && <p className="text-sm text-danger">{a.lastError}</p>}
          {a.guardrails?.pausedAt && (
            <div className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-sm text-danger">
              <strong>Sending paused by a guardrail</strong> ({formatDateTime(a.guardrails.pausedAt)}): {a.guardrails.pausedReason}
            </div>
          )}
          {a.guardrails && (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-subtle">
              <Gauge size={12} />
              <span>
                Today: <span className="text-ink">{a.guardrails.sentToday}</span> / {a.guardrails.dailyCap}
                {a.guardrails.warmupDay !== null && <> (warm-up, day {a.guardrails.warmupDay + 1})</>}
              </span>
              <span>
                Last 24 h: {a.guardrails.sent24h} sent · {a.guardrails.optOuts24h} opted out
              </span>
              {a.guardrails.failStreak > 0 && <span className="text-warning">{a.guardrails.failStreak} failed in a row</span>}
            </p>
          )}
        </div>
        <Button size="sm" variant="danger-ghost" className="shrink-0" disabled={busy} onClick={() => onAction("delete")} aria-label="Delete account" title="Delete account">
          <Trash2 size={13} />
        </Button>
      </div>
      <div className="flex flex-wrap gap-2 pl-11">
        {a.provider === "BAILEYS" && ["DISCONNECTED", "LOGGED_OUT", "ERROR"].includes(a.status) && (
          <Button size="sm" variant="primary" disabled={busy} onClick={() => onAction("connect")}>
            <Plug size={12} /> Connect
          </Button>
        )}
        {a.provider === "BAILEYS" && ["CONNECTED", "RECONNECTING", "ERROR"].includes(a.status) && (
          <Button size="sm" disabled={busy} onClick={() => onAction("reconnect")}>
            <RefreshCw size={12} /> Reconnect
          </Button>
        )}
        {a.status !== "DISCONNECTED" && a.status !== "LOGGED_OUT" && (
          <Button size="sm" disabled={busy} onClick={() => onAction("disconnect")}>
            <Unplug size={12} /> Disconnect
          </Button>
        )}
        {a.provider === "CLOUD_API" && a.status !== "CONNECTED" && (
          <Button size="sm" variant="primary" disabled={busy} onClick={() => onAction("connect")}>
            <Plug size={12} /> Enable
          </Button>
        )}
        {a.guardrails?.pausedAt && (
          <Button size="sm" variant="primary" disabled={busy} onClick={() => onAction("resume-sending")} title="Only after you have checked why it was paused">
            <PlayCircle size={12} /> Resume sending
          </Button>
        )}
        {a.provider === "BAILEYS" && (
          <Button size="sm" variant="danger-ghost" disabled={busy} onClick={() => onAction("remove-session")}>
            <LogOut size={12} /> Remove session
          </Button>
        )}
      </div>
      {a.provider === "BAILEYS" && ["CONNECTING", "QR_READY"].includes(a.status) && <QrPanel accountId={a.id} />}
      {a.provider === "CLOUD_API" && a.cloud && (
        <p className="text-sm text-ink-subtle">
          Phone number ID <code>{a.cloud.phoneNumberId}</code> · template {a.cloud.templateName ? <code>{a.cloud.templateName}</code> : "none (free-form text only inside the 24-hour window)"} ·
          webhook: <code>/webhooks/whatsapp</code>
        </p>
      )}
    </li>
  );
}

function QrPanel({ accountId }: { accountId: string }) {
  const [qr, setQr] = useState<string | null>(null);
  const [expires, setExpires] = useState<number | null>(null);
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const r = await apiFetch<{ qr: string | null; expiresInSeconds: number | null }>(`/api/whatsapp/accounts/${accountId}/qr`);
        if (!stop) {
          setQr(r.qr);
          setExpires(r.expiresInSeconds);
        }
      } catch {
        /* keep the last code */
      }
    };
    tick();
    const t = setInterval(tick, 2000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [accountId]);
  return (
    <div className="flex flex-wrap items-center gap-4 rounded-lg border border-line bg-surface-raised p-4">
      {qr ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={qr} alt="WhatsApp QR code" width={220} height={220} className="rounded-md bg-white p-2" />
      ) : (
        <div className="flex h-[220px] w-[220px] items-center justify-center rounded-md border border-dashed border-line text-sm text-ink-subtle">
          <Loader2 size={16} className="mr-2 animate-spin" /> Waiting for QR…
        </div>
      )}
      <ol className="min-w-[200px] flex-1 list-decimal space-y-1 pl-5 text-md text-ink-muted">
        <li>Open WhatsApp on the phone with this number.</li>
        <li>Settings → Linked devices → Link a device.</li>
        <li>Scan this code. It refreshes automatically{expires ? ` (expires in ${expires}s)` : ""}.</li>
        <li>The status changes to Connected only after WhatsApp confirms the link.</li>
      </ol>
    </div>
  );
}

function AddAccountCard({ runtime, onCreated }: { runtime: Runtime | null; onCreated: () => void }) {
  const toast = useToast();
  const [provider, setProvider] = useState<"BAILEYS" | "CLOUD_API">("BAILEYS");
  const [label, setLabel] = useState("");
  const [cloud, setCloud] = useState({ phoneNumberId: "", accessToken: "", appSecret: "", verifyToken: "", templateName: "", templateLanguage: "en" });
  const [phone, setPhone] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const body =
        provider === "BAILEYS"
          ? { provider, label: label.trim() }
          : { provider, label: label.trim(), phoneNumber: phone.trim() || null, cloud: { ...cloud, templateName: cloud.templateName.trim() || null } };
      await apiFetch("/api/whatsapp/accounts", { method: "POST", body: JSON.stringify(body) });
      toast(provider === "BAILEYS" ? "Account added — press Connect to show the QR code" : "Cloud API account added");
      setLabel("");
      setCloud({ phoneNumberId: "", accessToken: "", appSecret: "", verifyToken: "", templateName: "", templateLanguage: "en" });
      onCreated();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to add account", "error");
    } finally {
      setSaving(false);
    }
  }

  const disabled = runtime ? !runtime.enabled || !runtime.encryptionConfigured : false;
  return (
    <Card className="self-start">
      <CardHeader>
        <CardTitle>Add account</CardTitle>
      </CardHeader>
      <CardBody>
        <form onSubmit={submit} className="space-y-4">
          <Field label="Provider" htmlFor="wa-provider">
            <Select id="wa-provider" value={provider} onChange={(e) => setProvider(e.target.value as "BAILEYS" | "CLOUD_API")}>
              <option value="BAILEYS" disabled={runtime ? !runtime.baileysAllowed : false}>
                Baileys — scan a QR code (unofficial)
              </option>
              <option value="CLOUD_API">WhatsApp Business Cloud API (official)</option>
            </Select>
          </Field>
          <Field label="Name" htmlFor="wa-label" hint="e.g. Sales WhatsApp">
            <Input id="wa-label" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} required />
          </Field>
          {provider === "CLOUD_API" && (
            <>
              <Field label="Display phone number" htmlFor="wa-phone" hint="+country format">
                <Input id="wa-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+14155550100" />
              </Field>
              <Field label="Phone number ID" htmlFor="wa-pnid">
                <Input id="wa-pnid" value={cloud.phoneNumberId} onChange={(e) => setCloud({ ...cloud, phoneNumberId: e.target.value })} required />
              </Field>
              <Field label="Access token" htmlFor="wa-token" hint="Stored encrypted; never shown again">
                <Input id="wa-token" type="password" autoComplete="off" value={cloud.accessToken} onChange={(e) => setCloud({ ...cloud, accessToken: e.target.value })} required />
              </Field>
              <Field label="App secret" htmlFor="wa-secret" hint="Verifies webhook signatures">
                <Input id="wa-secret" type="password" autoComplete="off" value={cloud.appSecret} onChange={(e) => setCloud({ ...cloud, appSecret: e.target.value })} required />
              </Field>
              <Field label="Webhook verify token" htmlFor="wa-verify" hint="Any long random string; enter the same in Meta's webhook settings">
                <Input id="wa-verify" value={cloud.verifyToken} onChange={(e) => setCloud({ ...cloud, verifyToken: e.target.value })} required />
              </Field>
              <div className="grid grid-cols-[1fr_90px] gap-2">
                <Field label="Approved template" htmlFor="wa-template" hint="Body must have one {{1}} variable">
                  <Input id="wa-template" value={cloud.templateName} onChange={(e) => setCloud({ ...cloud, templateName: e.target.value })} />
                </Field>
                <Field label="Language" htmlFor="wa-lang">
                  <Input id="wa-lang" value={cloud.templateLanguage} onChange={(e) => setCloud({ ...cloud, templateLanguage: e.target.value })} />
                </Field>
              </div>
            </>
          )}
          <Button type="submit" variant="primary" size="lg" className="w-full justify-center" disabled={saving || disabled || !label.trim()}>
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
            Add account
          </Button>
          {provider === "BAILEYS" && <p className="text-xs text-ink-subtle">Session keys are stored encrypted in the database and are never sent to the browser.</p>}
        </form>
      </CardBody>
    </Card>
  );
}

function ConsentCard() {
  const toast = useToast();
  const [phone, setPhone] = useState("");
  const [status, setStatus] = useState<"OPTED_IN" | "OPTED_OUT">("OPTED_IN");
  const [source, setSource] = useState("");
  const [evidence, setEvidence] = useState("");
  const [lookup, setLookup] = useState<{ phone: string; state: ConsentState; history: { status: string; source: string; evidence: string | null; recordedBy: string | null; createdAt: string }[] } | null>(null);
  const [saving, setSaving] = useState(false);

  async function check() {
    try {
      const r = await apiFetch<{ history: { status: string; source: string; evidence: string | null; recordedBy: string | null; createdAt: string }[] }>(
        `/api/whatsapp/consent/${encodeURIComponent(phone.trim())}/history`
      );
      setLookup({ phone: phone.trim(), state: (r.history[0]?.status as ConsentState) ?? "UNKNOWN", history: r.history });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Lookup failed", "error");
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await apiFetch("/api/whatsapp/consent", { method: "POST", body: JSON.stringify({ phone: phone.trim(), status, source: source.trim(), evidence: evidence.trim() || null }) });
      toast(status === "OPTED_IN" ? "Opt-in recorded" : "Opt-out recorded — pending messages to this number were cancelled");
      setEvidence("");
      await check();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to record consent", "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck size={15} /> Consent records
        </CardTitle>
      </CardHeader>
      <CardBody className="space-y-4">
        <p className="text-md text-ink-muted">
          Record how a contact agreed to WhatsApp messages (form, enquiry, signed sheet…). Only numbers whose latest record is an opt-in can receive campaign messages.
        </p>
        <form onSubmit={save} className="grid gap-3 sm:grid-cols-2">
          <Field label="Phone (+country)" htmlFor="c-phone">
            <Input id="c-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+923001234567" required />
          </Field>
          <Field label="Record" htmlFor="c-status">
            <Select id="c-status" value={status} onChange={(e) => setStatus(e.target.value as "OPTED_IN" | "OPTED_OUT")}>
              <option value="OPTED_IN">Opted in</option>
              <option value="OPTED_OUT">Opted out</option>
            </Select>
          </Field>
          <Field label="Source" htmlFor="c-source" hint="e.g. website form, inbound enquiry" className="sm:col-span-2">
            <Input id="c-source" value={source} onChange={(e) => setSource(e.target.value)} required minLength={2} />
          </Field>
          <Field label="Evidence" htmlFor="c-evidence" hint={status === "OPTED_IN" ? "Required: when and how they agreed" : "Optional"} className="sm:col-span-2">
            <Textarea id="c-evidence" rows={2} value={evidence} onChange={(e) => setEvidence(e.target.value)} required={status === "OPTED_IN"} />
          </Field>
          <div className="flex gap-2 sm:col-span-2">
            <Button type="submit" variant="primary" disabled={saving || !phone.trim() || !source.trim()}>
              {saving ? <Loader2 size={13} className="animate-spin" /> : <Link2 size={13} />} Save record
            </Button>
            <Button type="button" variant="ghost" onClick={check} disabled={!phone.trim()}>
              Check history
            </Button>
          </div>
        </form>
        {lookup && (
          <div className="rounded-lg border border-line p-3">
            <p className="mb-2 text-md text-ink">
              {lookup.phone}:{" "}
              <Badge tone={lookup.state === "OPTED_IN" ? "success" : lookup.state === "OPTED_OUT" ? "danger" : "neutral"}>{lookup.state.replace("_", " ").toLowerCase()}</Badge>
            </p>
            {lookup.history.length === 0 ? (
              <p className="text-sm text-ink-subtle">No records.</p>
            ) : (
              <ul className="space-y-1 text-sm text-ink-muted">
                {lookup.history.map((h, i) => (
                  <li key={i}>
                    {formatDateTime(h.createdAt)} · {h.status} · {h.source}
                    {h.evidence ? ` — ${h.evidence}` : ""} {h.recordedBy ? `(by ${h.recordedBy})` : ""}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </CardBody>
    </Card>
  );
}

function GuardrailSummary({ g }: { g: WhatsAppGuardrailSettings }) {
  const rules = [
    g.warmup ? `New numbers warm up: ${g.warmup.map((w) => `${w.cap}/day until day ${w.untilDay}`).join(", ")}, then ${g.maxPerDay}/day.` : `At most ${g.maxPerDay} messages per day.`,
    `At most ${g.perMinute} messages per minute, one at a time.`,
    g.recipientCooldownDays > 0 ? `A number is not messaged again for ${g.recipientCooldownDays} days unless it replies.` : null,
    g.sendWindow ? `Only sent ${g.sendWindow} in the recipient's local time.` : null,
    `Sending pauses automatically after ${g.maxConsecutiveFailures} failures in a row, if ${Math.round(g.maxOptOutRate * 100)}% or more recipients opt out in 24 h, or if WhatsApp refuses the number.`,
    "Every message includes how to opt out; link shorteners and ALL-CAPS messages are blocked.",
  ].filter(Boolean);
  return (
    <div>
      <p className="flex items-center gap-1.5 font-medium text-ink">
        <ShieldCheck size={14} className="text-success" /> Sending guardrails
      </p>
      <ul className="ml-5 mt-1 list-disc space-y-0.5 text-sm">
        {rules.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>
    </div>
  );
}
