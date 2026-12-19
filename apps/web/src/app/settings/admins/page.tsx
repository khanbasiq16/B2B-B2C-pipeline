"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, ShieldCheck, Trash2, UserPlus } from "lucide-react";
import { DashboardShell } from "@/components/layout/DashboardShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/Card";
import { ErrorState } from "@/components/ui/EmptyState";
import { Field, Input } from "@/components/ui/Field";
import { ConfirmDialog } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useAuthGuard } from "@/lib/useAuthGuard";
import type { AdminUser, AdminUsersResponse } from "@/types";

export default function AdminUsersPage() {
  const ready = useAuthGuard();
  if (!ready) return null;

  return (
    <DashboardShell breadcrumbs={[{ label: "Settings", href: "/settings" }, { label: "Admin Users" }]}>
      <AdminUsersContent />
    </DashboardShell>
  );
}

function AdminUsersContent() {
  const toast = useToast();
  const [data, setData] = useState<AdminUsersResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<AdminUser | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await apiFetch<AdminUsersResponse>("/api/admin-users"));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load admin users");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function register(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (password !== confirm) {
      setFormError("Passwords do not match");
      return;
    }
    setSaving(true);
    try {
      const created = await apiFetch<AdminUser>("/api/admin-users", {
        method: "POST",
        body: JSON.stringify({ username, password }),
      });
      toast(`Admin "${created.username}" registered`);
      setUsername("");
      setPassword("");
      setConfirm("");
      load();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : "Failed to register admin");
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/admin-users/${deleteTarget.id}`, { method: "DELETE" });
      toast(`Admin "${deleteTarget.username}" removed`);
      setDeleteTarget(null);
      load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to remove admin", "error");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <PageHeader title="Admin Users" subtitle="Register additional admins who can sign in to this dashboard." />

      {error && <ErrorState message={error} onRetry={load} className="mb-4" />}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
        <Card>
          <CardHeader>
            <CardTitle>Admins</CardTitle>
          </CardHeader>
          <CardBody className="p-0">
            {!data ? (
              <div className="space-y-2 p-5">
                <Skeleton className="h-10" />
                <Skeleton className="h-10" />
              </div>
            ) : (
              <ul className="divide-y divide-line">
                <li className="flex items-center gap-3 px-5 py-3.5">
                  <ShieldCheck size={16} className="shrink-0 text-accent" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-md font-medium text-ink">{data.envAdmin}</p>
                    <p className="text-sm text-ink-subtle">Primary admin (configured in .env)</p>
                  </div>
                  {data.currentUser === data.envAdmin && <Badge>You</Badge>}
                </li>
                {data.users.map((u) => (
                  <li key={u.id} className="flex items-center gap-3 px-5 py-3.5">
                    <ShieldCheck size={16} className="shrink-0 text-ink-subtle" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-md font-medium text-ink">{u.username}</p>
                      <p className="truncate text-sm text-ink-subtle">
                        Added {formatDateTime(u.createdAt)}
                        {u.createdBy ? ` by ${u.createdBy}` : ""}
                      </p>
                    </div>
                    {data.currentUser === u.username ? (
                      <Badge>You</Badge>
                    ) : (
                      <Button
                        variant="danger-ghost"
                        size="icon"
                        aria-label={`Remove ${u.username}`}
                        onClick={() => setDeleteTarget(u)}
                      >
                        <Trash2 size={14} />
                      </Button>
                    )}
                  </li>
                ))}
                {data.users.length === 0 && (
                  <li className="px-5 py-3.5 text-sm text-ink-subtle">No additional admins registered yet.</li>
                )}
              </ul>
            )}
          </CardBody>
        </Card>

        <Card className="self-start">
          <CardHeader>
            <CardTitle>Register new admin</CardTitle>
          </CardHeader>
          <CardBody>
            <form onSubmit={register} className="space-y-4">
              {formError && <ErrorState message={formError} />}
              <Field label="Username" htmlFor="new-admin-username" hint="3-64 characters: letters, numbers, . _ @ -">
                <Input
                  id="new-admin-username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="off"
                  required
                />
              </Field>
              <Field label="Password" htmlFor="new-admin-password" hint="At least 8 characters">
                <Input
                  id="new-admin-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="new-password"
                  minLength={8}
                  required
                />
              </Field>
              <Field label="Confirm password" htmlFor="new-admin-confirm">
                <Input
                  id="new-admin-confirm"
                  type="password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  autoComplete="new-password"
                  required
                />
              </Field>
              <Button type="submit" variant="primary" size="lg" className="w-full justify-center" disabled={saving}>
                {saving ? <Loader2 size={14} className="animate-spin" /> : <UserPlus size={14} />}
                {saving ? "Registering…" : "Register admin"}
              </Button>
            </form>
          </CardBody>
        </Card>
      </div>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title="Remove admin"
        message={`"${deleteTarget?.username}" will no longer be able to sign in.`}
        confirmLabel="Remove"
        destructive
        loading={deleting}
        onConfirm={remove}
      />
    </>
  );
}
