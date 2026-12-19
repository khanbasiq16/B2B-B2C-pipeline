"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Info, Plus, Sparkles } from "lucide-react";
import { ProviderCard } from "@/components/ai/ProviderCard";
import { ProviderModal } from "@/components/ai/ProviderModal";
import { DashboardShell } from "@/components/layout/DashboardShell";
import { PageHeader, SectionHeader } from "@/components/layout/PageHeader";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ErrorState } from "@/components/ui/EmptyState";
import { ConfirmDialog } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import { AI_STATUS_LABEL, AI_STATUS_TONE } from "@/components/ai/aiStatus";
import { useAuthGuard } from "@/lib/useAuthGuard";
import type { AIProviderConfig, AIProvidersResponse, AITestResponse } from "@/types";

export default function AIModelsPage() {
  const ready = useAuthGuard();
  if (!ready) return null;

  return (
    <DashboardShell breadcrumbs={[{ label: "Settings", href: "/settings" }, { label: "AI Models" }]}>
      <AIModelsContent />
    </DashboardShell>
  );
}

function AIModelsContent() {
  const toast = useToast();
  const [data, setData] = useState<AIProvidersResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [modalFor, setModalFor] = useState<AIProviderConfig | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, AITestResponse>>({});
  const [activateTarget, setActivateTarget] = useState<AIProviderConfig | null>(null);
  const [activating, setActivating] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await apiFetch<AIProvidersResponse>("/api/ai/providers"));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load AI providers");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function test(config: AIProviderConfig) {
    if (!config.id) return;
    setTestingId(config.id);
    try {
      const result = await apiFetch<AITestResponse>(`/api/ai/providers/${config.id}/test`, {
        method: "POST",
      });
      setResults((r) => ({ ...r, [config.id!]: result }));
      toast(
        result.ok ? `${result.label} connected in ${result.latencyMs}ms` : `${result.label}: ${result.message}`,
        result.ok ? "success" : "error"
      );
      load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Test failed", "error");
    } finally {
      setTestingId(null);
    }
  }

  async function activate() {
    if (!activateTarget?.id) return;
    setActivating(true);
    try {
      await apiFetch(`/api/ai/providers/${activateTarget.id}/activate`, {
        method: "POST",
        // The server blocks activation of a broken provider. Billing failures
        // are the one case an admin may knowingly accept (e.g. they are topping
        // the account up), so the confirmation dialog doubles as that consent.
        body: JSON.stringify({ acknowledgeBilling: true, force: true }),
      });
      toast(`${activateTarget.label} is now the active AI provider`);
      setActivateTarget(null);
      load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to activate", "error");
    } finally {
      setActivating(false);
    }
  }

  const active = data?.providers.find((p) => p.isActive) ?? null;
  const current = activateTarget ? active : null;

  return (
    <>
      <PageHeader
        title="AI Models"
        subtitle="Configure the AI provider used for lead analysis and personalized outreach."
        actions={
          <Button
            variant="primary"
            size="lg"
            className="h-10"
            onClick={() => {
              setModalFor(null);
              setModalOpen(true);
            }}
          >
            <Plus size={15} />
            Add Provider
          </Button>
        }
      />

      {error && <ErrorState message={error} onRetry={load} className="mb-4" />}

      {data && !data.encryptionConfigured && (
        <ErrorState
          className="mb-4"
          message="AI_CONFIG_ENCRYPTION_KEY is not set on the server. API keys cannot be stored until it is configured and the API and worker are restarted."
        />
      )}

      <section className="mb-6 rounded-xl border border-line bg-surface p-5">
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
            <Sparkles size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-2xs font-semibold uppercase tracking-wider text-ink-subtle">Active AI</p>
            {data === null ? (
              <Skeleton className="mt-1.5 h-4 w-40" />
            ) : active ? (
              <>
                <p className="mt-0.5 truncate text-lg font-semibold text-ink">{active.label}</p>
                <p className="truncate font-mono text-sm text-ink-muted">{active.model}</p>
              </>
            ) : (
              <p className="mt-0.5 text-lg font-semibold text-ink-muted">None configured</p>
            )}
          </div>
          {active && (
            <Badge tone={AI_STATUS_TONE[active.status]} dot>
              {AI_STATUS_LABEL[active.status]}
            </Badge>
          )}
        </div>

        {active && !active.canActivate && (
          <div className="mt-4 flex gap-2.5 rounded-lg border border-danger-border bg-danger-soft px-4 py-3">
            <AlertTriangle size={15} className="mt-0.5 shrink-0 text-danger" />
            <p className="text-sm leading-relaxed text-ink-muted">
              <span className="font-medium text-danger">
                The active provider cannot currently serve requests.
              </span>{" "}
              {active.lastError ?? "Fix its configuration below, or activate a working provider."} AI
              lead analysis and email generation will keep failing until this is resolved.
            </p>
          </div>
        )}

        {active && active.status === "INSUFFICIENT_CREDITS" && (
          <div className="mt-4 flex gap-2.5 rounded-lg border border-warning-border bg-warning-soft px-4 py-3">
            <AlertTriangle size={15} className="mt-0.5 shrink-0 text-warning" />
            <p className="text-sm leading-relaxed text-ink-muted">
              <span className="font-medium text-warning">Billing required.</span> The key is valid but
              the account has no usable credits, so AI requests will fail until credits are added.
            </p>
          </div>
        )}
      </section>

      <SectionHeader title="Available Providers" />

      {data === null ? (
        <div className="space-y-4">
          <Skeleton className="h-[260px] rounded-xl" />
          <Skeleton className="h-[260px] rounded-xl" />
        </div>
      ) : (
        <div className="space-y-4">
          {data.providers.map((config) => (
            <ProviderCard
              key={config.provider}
              config={config}
              // Guard against null === null matching every unconfigured card.
              testing={config.id !== null && testingId === config.id}
              testResult={config.id ? results[config.id] ?? null : null}
              onTest={test}
              onEdit={(c) => {
                setModalFor(c);
                setModalOpen(true);
              }}
              onActivate={setActivateTarget}
            />
          ))}
        </div>
      )}

      <ProviderModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        config={modalFor}
        onSaved={load}
      />

      <ConfirmDialog
        open={Boolean(activateTarget)}
        onOpenChange={(open) => !open && setActivateTarget(null)}
        title="Switch AI Provider?"
        confirmLabel={`Activate ${activateTarget?.label ?? ""}`}
        loading={activating}
        message={
          <>
            New AI requests will use{" "}
            <strong className="text-ink">
              {activateTarget?.label} · {activateTarget?.model}
            </strong>
            .
            {current && (
              <>
                {" "}
                The current active provider,{" "}
                <strong className="text-ink">
                  {current.label} · {current.model}
                </strong>
                , will be deactivated.
              </>
            )}{" "}
            Existing in-flight jobs finish on their current provider; everything queued afterwards
            switches over within a few seconds. No restart is needed.
            {activateTarget?.status === "INSUFFICIENT_CREDITS" && (
              <span className="mt-3 block rounded-lg border border-warning-border bg-warning-soft px-3 py-2.5 text-warning">
                This provider currently reports no usable API credits. AI requests will keep failing
                until billing is resolved with the provider.
              </span>
            )}
          </>
        }
        onConfirm={activate}
      />
    </>
  );
}
