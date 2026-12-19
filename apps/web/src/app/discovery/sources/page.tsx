"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { DashboardShell } from "@/components/layout/DashboardShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/Card";
import { ErrorState } from "@/components/ui/EmptyState";
import { Field, Input, Textarea } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useAuthGuard } from "@/lib/useAuthGuard";
import type { DiscoverySourceInfo } from "@/types";

const EXAMPLE_DIRECTORY = {
  listUrl: "https://directory.example/search?what={query}&where={city}&page={page}",
  itemSelector: ".result",
  fields: {
    name: { selector: "h2" },
    website: { selector: "a.website", attr: "href" },
    phone: { selector: ".phone" },
    address: { selector: ".address" },
  },
  startPage: 1,
  maxPages: 3,
  minIntervalMs: 3000,
  termsNote: "Checked the directory's terms on <date>: automated listing access allowed for …",
};

export default function SourcesPage() {
  const ready = useAuthGuard();
  if (!ready) return null;
  return (
    <DashboardShell breadcrumbs={[{ label: "Lead Discovery", href: "/discovery" }, { label: "Sources" }]}>
      <Content />
    </DashboardShell>
  );
}

function Content() {
  const toast = useToast();
  const [sources, setSources] = useState<DiscoverySourceInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ slug: string; name: string; json: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setSources((await apiFetch<{ sources: DiscoverySourceInfo[] }>("/api/lead-database/sources")).sources);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load sources");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function toggle(s: DiscoverySourceInfo) {
    setBusy(s.id);
    try {
      await apiFetch(`/api/lead-database/sources/${encodeURIComponent(s.id)}`, { method: "PATCH", body: JSON.stringify({ enabled: !s.enabled }) });
      load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to update source", "error");
    } finally {
      setBusy(null);
    }
  }

  async function saveDirectory() {
    if (!editing) return;
    let config: unknown;
    try {
      config = JSON.parse(editing.json);
    } catch {
      toast("Configuration is not valid JSON", "error");
      return;
    }
    setSaving(true);
    try {
      await apiFetch("/api/lead-database/sources/directories", { method: "PUT", body: JSON.stringify({ slug: editing.slug, name: editing.name, config, enabled: false }) });
      toast("Directory saved (disabled — enable it after testing)");
      setEditing(null);
      load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to save directory", "error");
    } finally {
      setSaving(false);
    }
  }

  async function removeDirectory(s: DiscoverySourceInfo) {
    setBusy(s.id);
    try {
      await apiFetch(`/api/lead-database/sources/directories/${encodeURIComponent(s.id.slice("directory:".length))}`, { method: "DELETE" });
      load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to delete directory", "error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHeader
        title="Discovery Sources"
        subtitle="Where leads come from. API keys live only in server environment variables and are never sent to the browser."
        actions={
          <Button variant="secondary" size="lg" className="h-10" onClick={() => setEditing({ slug: "", name: "", json: JSON.stringify(EXAMPLE_DIRECTORY, null, 2) })}>
            <Plus size={14} /> Add directory
          </Button>
        }
      />
      {error && <ErrorState message={error} onRetry={load} className="mb-4" />}
      {!sources ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {sources.map((s) => (
            <Card key={s.id}>
              <CardHeader>
                <CardTitle>{s.name}</CardTitle>
                <Badge tone="neutral">{s.kind}</Badge>
                {s.role === "enrichment" && <Badge tone="info">enrichment only</Badge>}
                <span className="flex-1" />
                <Badge tone={s.configured ? "success" : "warning"}>{s.configured ? "configured" : "not configured"}</Badge>
                <Badge tone={s.enabled ? "accent" : "neutral"}>{s.enabled ? "enabled" : "disabled"}</Badge>
              </CardHeader>
              <CardBody className="space-y-2 text-md">
                {!s.configured && s.unavailableReason && <p className="text-warning">{s.unavailableReason}</p>}
                {s.requiredEnv.length > 0 && (
                  <p className="text-ink-muted">
                    Needs: <code className="text-sm">{s.requiredEnv.join(", ")}</code>
                  </p>
                )}
                <p className="text-ink-muted">Rate limit: {s.rateLimit}</p>
                <p className="text-sm text-ink-subtle">{s.terms}</p>
                {s.attribution && <p className="text-sm text-ink-subtle">Attribution: {s.attribution}</p>}
                <p className="text-sm text-ink-subtle">
                  {s.totalRecords} records · {s.errorCount} errors · last success {s.lastSuccessAt ? formatDateTime(s.lastSuccessAt) : "never"}
                  {!s.liveVerified && " · live verification pending"}
                </p>
                {s.lastError && <p className="text-sm text-danger">Last error ({formatDateTime(s.lastErrorAt)}): {s.lastError}</p>}
                <div className="flex gap-2 pt-1">
                  <Button size="sm" variant="secondary" onClick={() => toggle(s)} disabled={busy === s.id}>
                    {busy === s.id && <Loader2 size={12} className="animate-spin" />}
                    {s.enabled ? "Disable" : "Enable"}
                  </Button>
                  {s.kind === "directory" && (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => setEditing({ slug: s.id.slice(10), name: s.name, json: JSON.stringify(s.config ?? {}, null, 2) })}>
                        Edit
                      </Button>
                      <Button size="sm" variant="danger-ghost" onClick={() => removeDirectory(s)} disabled={busy === s.id}>
                        <Trash2 size={12} /> Delete
                      </Button>
                    </>
                  )}
                </div>
              </CardBody>
            </Card>
          ))}
        </div>
      )}

      <Modal
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        title="Directory source"
        description="Each directory has its own URL template and CSS selectors. Check its terms before enabling it; robots.txt is always honoured."
        className="max-w-[640px]"
        footer={
          <>
            <span className="flex-1" />
            <Button onClick={() => setEditing(null)}>Cancel</Button>
            <Button variant="primary" onClick={saveDirectory} disabled={saving || !editing?.slug || !editing?.name}>
              {saving && <Loader2 size={12} className="animate-spin" />} Save
            </Button>
          </>
        }
      >
        {editing && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Slug" htmlFor="dir-slug" hint="lowercase, digits, dashes">
                <Input id="dir-slug" value={editing.slug} onChange={(e) => setEditing({ ...editing, slug: e.target.value })} />
              </Field>
              <Field label="Name" htmlFor="dir-name">
                <Input id="dir-name" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
              </Field>
            </div>
            <Field label="Configuration (JSON)" htmlFor="dir-json" hint="Placeholders: {query} {location} {city} {country} {page}">
              <Textarea id="dir-json" rows={14} className="font-mono text-sm" value={editing.json} onChange={(e) => setEditing({ ...editing, json: e.target.value })} />
            </Field>
          </div>
        )}
      </Modal>
    </>
  );
}
