"use client";

import { useCallback, useEffect, useState } from "react";
import { KeyRound, Loader2, Plus, RotateCw, ShieldOff } from "lucide-react";
import { DashboardShell } from "@/components/layout/DashboardShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/Card";
import { CopyButton } from "@/components/ui/CopyButton";
import { ErrorState } from "@/components/ui/EmptyState";
import { Field, Input, Select } from "@/components/ui/Field";
import { ConfirmDialog } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useAuthGuard } from "@/lib/useAuthGuard";
import type { ExtensionTokenRecord } from "@/types";

const STATUS_TONE: Record<ExtensionTokenRecord["status"], BadgeTone> = { ACTIVE: "success", EXPIRED: "warning", REVOKED: "neutral" };

export default function ExtensionTokensPage() {
  const ready = useAuthGuard();
  if (!ready) return null;
  return (
    <DashboardShell breadcrumbs={[{ label: "Settings", href: "/settings" }, { label: "Extension Tokens" }]}>
      <ExtensionTokensContent />
    </DashboardShell>
  );
}

function ExtensionTokensContent() {
  const toast = useToast();
  const [tokens, setTokens] = useState<ExtensionTokenRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("My Chrome");
  const [days, setDays] = useState("90");
  const [creating, setCreating] = useState(false);
  const [freshToken, setFreshToken] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ExtensionTokenRecord | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setTokens((await apiFetch<{ tokens: ExtensionTokenRecord[] }>("/api/extension-tokens")).tokens);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load tokens");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      const res = await apiFetch<{ token: string }>("/api/extension-tokens", {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), expiresInDays: Number(days) }),
      });
      setFreshToken(res.token);
      load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to create token", "error");
    } finally {
      setCreating(false);
    }
  }

  async function rotate(t: ExtensionTokenRecord) {
    setBusy(t.id);
    try {
      const res = await apiFetch<{ token: string }>(`/api/extension-tokens/${t.id}/rotate`, { method: "POST", body: "{}" });
      setFreshToken(res.token);
      toast(`"${t.name}" rotated — the old token no longer works`);
      load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to rotate token", "error");
    } finally {
      setBusy(null);
    }
  }

  async function revoke() {
    if (!revokeTarget) return;
    setBusy(revokeTarget.id);
    try {
      await apiFetch(`/api/extension-tokens/${revokeTarget.id}/revoke`, { method: "POST", body: "{}" });
      toast(`"${revokeTarget.name}" revoked`);
      setRevokeTarget(null);
      load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to revoke token", "error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHeader
        title="Extension Tokens"
        subtitle="Tokens for the Lead Discovery Chrome extension. They can only list capture-ready campaigns and submit Google captures."
      />
      {error && <ErrorState message={error} onRetry={load} className="mb-4" />}

      {freshToken && (
        <Card className="mb-5 border-success-border">
          <CardBody className="space-y-2">
            <p className="text-md font-medium text-ink">Copy this token now — it won&apos;t be shown again.</p>
            <div className="flex items-center gap-2 rounded-md border border-line bg-surface-raised px-3 py-2">
              <code className="min-w-0 flex-1 break-all font-mono text-sm text-ink">{freshToken}</code>
              <CopyButton value={freshToken} label="Copy token" />
            </div>
            <p className="text-sm text-ink-subtle">Paste it in the extension: Connection settings → Extension token → Save.</p>
            <Button size="sm" variant="ghost" onClick={() => setFreshToken(null)}>
              Done
            </Button>
          </CardBody>
        </Card>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Card>
          <CardHeader>
            <CardTitle>Tokens</CardTitle>
          </CardHeader>
          {!tokens ? (
            <CardBody>
              <Skeleton className="h-16" />
            </CardBody>
          ) : tokens.length === 0 ? (
            <CardBody className="text-md text-ink-subtle">No tokens yet.</CardBody>
          ) : (
            <ul className="divide-y divide-line">
              {tokens.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                  <KeyRound size={15} className="shrink-0 text-ink-subtle" />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-md font-medium text-ink">
                      {t.name} <Badge tone={STATUS_TONE[t.status]}>{t.status}</Badge>
                    </p>
                    <p className="text-sm text-ink-subtle">
                      <code>{t.tokenPrefix}…</code> · expires {formatDateTime(t.expiresAt)} · last used{" "}
                      {t.lastUsedAt ? formatDateTime(t.lastUsedAt) : "never"}
                    </p>
                  </div>
                  {t.status === "ACTIVE" && (
                    <div className="flex gap-1">
                      <Button size="sm" variant="ghost" onClick={() => rotate(t)} disabled={busy === t.id}>
                        <RotateCw size={12} /> Rotate
                      </Button>
                      <Button size="sm" variant="danger-ghost" onClick={() => setRevokeTarget(t)} disabled={busy === t.id}>
                        <ShieldOff size={12} /> Revoke
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="self-start">
          <CardHeader>
            <CardTitle>New token</CardTitle>
          </CardHeader>
          <CardBody>
            <form onSubmit={create} className="space-y-4">
              <Field label="Name" htmlFor="tok-name" hint="Which browser or person uses it">
                <Input id="tok-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required />
              </Field>
              <Field label="Expires after" htmlFor="tok-days">
                <Select id="tok-days" value={days} onChange={(e) => setDays(e.target.value)}>
                  <option value="30">30 days</option>
                  <option value="90">90 days</option>
                  <option value="180">180 days</option>
                  <option value="365">365 days</option>
                </Select>
              </Field>
              <Button type="submit" variant="primary" size="lg" className="w-full justify-center" disabled={creating || !name.trim()}>
                {creating ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
                Create token
              </Button>
            </form>
          </CardBody>
        </Card>
      </div>

      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={(open) => !open && setRevokeTarget(null)}
        title="Revoke token"
        message={`The extension using "${revokeTarget?.name}" will stop working immediately.`}
        confirmLabel="Revoke"
        destructive
        loading={busy === revokeTarget?.id}
        onConfirm={revoke}
      />
    </>
  );
}
