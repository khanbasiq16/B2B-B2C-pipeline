"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Boxes, Loader2, RefreshCw, Search, Zap } from "lucide-react";
import { DashboardShell } from "@/components/layout/DashboardShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState, ErrorState } from "@/components/ui/EmptyState";
import { Select } from "@/components/ui/Field";
import { Skeleton } from "@/components/ui/Skeleton";
import { Tooltip } from "@/components/ui/Tooltip";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatRelative } from "@/lib/format";
import { useAuthGuard } from "@/lib/useAuthGuard";
import {
  AVAILABILITY_LABEL,
  AVAILABILITY_TONE,
  formatCost,
  matchesFilter,
  MODEL_FILTERS,
  PRICING_LABEL,
  PRICING_TONE,
  type ModelFilter,
} from "@/components/ai/modelDisplay";
import type { AIModel, AIProviderConfig, AIProvidersResponse, ModelTestResult } from "@/types";

export default function ModelsPage() {
  const ready = useAuthGuard();
  if (!ready) return null;
  return (
    <DashboardShell breadcrumbs={[{ label: "Settings", href: "/settings" }, { label: "Models" }]}>
      <ModelsContent />
    </DashboardShell>
  );
}

function ModelsContent() {
  const toast = useToast();
  const [models, setModels] = useState<AIModel[] | null>(null);
  const [providers, setProviders] = useState<AIProviderConfig[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ModelFilter>("ALL");
  const [providerFilter, setProviderFilter] = useState("");
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [bulkTesting, setBulkTesting] = useState(false);

  const load = useCallback(async () => {
    try {
      const [modelData, providerData] = await Promise.all([
        apiFetch<{ models: AIModel[] }>("/api/ai/models"),
        apiFetch<AIProvidersResponse>("/api/ai/providers"),
      ]);
      setModels(modelData.models);
      setProviders(providerData.providers);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load models");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  /** Discovery is always live — the provider is the authority on what exists. */
  async function refresh(provider: AIProviderConfig) {
    setRefreshingId(provider.id);
    try {
      const data = await apiFetch<{ discovered: number }>(
        `/api/ai/providers/${provider.id}/models/refresh`,
        { method: "POST" }
      );
      toast(`${provider.label}: ${data.discovered} models discovered`);
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Could not fetch models", "error");
    } finally {
      setRefreshingId(null);
    }
  }

  async function toggle(model: AIModel) {
    try {
      await apiFetch(`/api/ai/models/${model.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !model.enabled }),
      });
      setModels((current) =>
        current?.map((m) => (m.id === model.id ? { ...m, enabled: !m.enabled } : m)) ?? null
      );
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Could not update model", "error");
    }
  }

  async function testOne(model: AIModel) {
    setTestingId(model.id);
    try {
      const { result } = await apiFetch<{ result: ModelTestResult }>(
        `/api/ai/models/${model.id}/test`,
        { method: "POST" }
      );
      toast(
        result.ok
          ? `${result.displayName} responded in ${result.latencyMs}ms`
          : `${result.displayName}: ${result.message}`,
        result.ok ? "success" : "error"
      );
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Test failed", "error");
    } finally {
      setTestingId(null);
    }
  }

  /** One failing model never aborts the run — the backend runs them settled. */
  async function testAll() {
    setBulkTesting(true);
    try {
      const { results } = await apiFetch<{ results: ModelTestResult[] }>("/api/ai/models/test-all", {
        method: "POST",
      });
      const passed = results.filter((r) => r.ok).length;
      toast(`${passed} of ${results.length} enabled models responded`, passed > 0 ? "success" : "error");
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Bulk test failed", "error");
    } finally {
      setBulkTesting(false);
    }
  }

  const visible = useMemo(() => {
    if (!models) return [];
    const q = query.trim().toLowerCase();
    return models.filter(
      (m) =>
        matchesFilter(m, filter) &&
        (!providerFilter || m.providerConfigId === providerFilter) &&
        (!q ||
          m.displayName.toLowerCase().includes(q) ||
          m.providerModelId.toLowerCase().includes(q))
    );
  }, [models, filter, providerFilter, query]);

  const enabledCount = models?.filter((m) => m.enabled).length ?? 0;

  return (
    <>
      <PageHeader
        title="Models"
        subtitle="Models discovered from your connected providers. Enable the ones this workspace may use."
        actions={
          <Button
            size="lg"
            className="h-10"
            onClick={testAll}
            disabled={bulkTesting || enabledCount === 0}
          >
            {bulkTesting ? <Loader2 size={13} className="animate-spin" /> : <Zap size={13} />}
            Test All Enabled
          </Button>
        }
      />

      {error && <ErrorState message={error} onRetry={load} className="mb-4" />}

      <section className="mb-5 rounded-xl border border-line bg-surface p-4">
        <p className="mb-3 text-2xs font-semibold uppercase tracking-wider text-ink-subtle">
          Refresh from provider
        </p>
        {providers.length === 0 ? (
          <p className="text-sm text-ink-muted">
            No providers connected yet. Connect one in{" "}
            <a href="/settings/ai" className="text-accent hover:text-accent-hover">
              AI Providers
            </a>
            .
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {providers.map((p) => (
              <Button
                key={p.id}
                size="sm"
                onClick={() => refresh(p)}
                disabled={refreshingId !== null}
              >
                {refreshingId === p.id ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <RefreshCw size={12} />
                )}
                {p.label}
                <span className="tabular ml-1 text-ink-subtle">{p.modelCount}</span>
              </Button>
            ))}
          </div>
        )}
      </section>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-subtle" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search models…"
            className="h-10 w-full rounded-lg border border-line bg-surface pl-9 pr-3 text-md text-ink transition-colors placeholder:text-ink-subtle hover:border-line-strong focus:border-accent focus:outline-none"
          />
        </div>
        <Select
          value={providerFilter}
          onChange={(e) => setProviderFilter(e.target.value)}
          aria-label="Provider"
          className="h-10 w-auto min-w-[160px]"
        >
          <option value="">All providers</option>
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </Select>
        <span className="flex-1" />
        <div className="flex flex-wrap gap-1">
          {MODEL_FILTERS.map((f) => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id)}
              className={cn(
                "rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors",
                filter === f.id ? "bg-accent-soft text-accent" : "text-ink-muted hover:bg-surface-hover hover:text-ink"
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-clip rounded-xl border border-line bg-surface">
        {models === null ? (
          <div className="space-y-px">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-[68px]" />
            ))}
          </div>
        ) : visible.length === 0 ? (
          <EmptyState
            icon={<Boxes size={18} />}
            title={models.length === 0 ? "No models discovered yet" : "No models match these filters"}
            message={
              models.length === 0
                ? "Use Refresh from provider above to pull the models your account can actually see."
                : "Try a different filter or search term."
            }
          />
        ) : (
          <ul className="divide-y divide-line">
            {visible.map((model) => (
              <li key={model.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <input
                  type="checkbox"
                  checked={model.enabled}
                  onChange={() => toggle(model)}
                  aria-label={`Enable ${model.displayName}`}
                  className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-accent"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-md font-medium text-ink">{model.displayName}</p>
                  <p className="truncate font-mono text-sm text-ink-subtle">{model.providerModelId}</p>
                </div>

                <Badge tone="neutral">{model.providerLabel}</Badge>

                {model.contextWindow != null && (
                  <Tooltip content="Context window reported by the provider">
                    <span className="tabular hidden text-sm text-ink-muted lg:inline">
                      {(model.contextWindow / 1000).toFixed(0)}K
                    </span>
                  </Tooltip>
                )}

                <div className="hidden gap-1 xl:flex">
                  {model.supportsTools && <Badge tone="info">Tools</Badge>}
                  {model.supportsVision && <Badge tone="info">Vision</Badge>}
                  {model.supportsJson && <Badge tone="info">JSON</Badge>}
                </div>

                <Tooltip content={formatCost(model)}>
                  <span>
                    <Badge tone={PRICING_TONE[model.pricingTier]}>
                      {PRICING_LABEL[model.pricingTier]}
                    </Badge>
                  </span>
                </Tooltip>

                <Tooltip content={model.lastError ?? (model.lastTestedAt ? `Tested ${formatRelative(model.lastTestedAt)}` : "Never tested")}>
                  <span>
                    <Badge tone={AVAILABILITY_TONE[model.availability]} dot>
                      {AVAILABILITY_LABEL[model.availability]}
                    </Badge>
                  </span>
                </Tooltip>

                <Button size="sm" onClick={() => testOne(model)} disabled={testingId !== null}>
                  {testingId === model.id ? <Loader2 size={12} className="animate-spin" /> : "Test"}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {models && models.length > 0 && (
        <p className="mt-3 text-sm text-ink-subtle">
          {visible.length} shown · {enabledCount} enabled · {models.length} discovered. Cost and
          capability data comes from each provider; blank means the provider did not report it.
        </p>
      )}
    </>
  );
}
