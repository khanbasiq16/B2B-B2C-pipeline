"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, Loader2, Route, Save, Shuffle } from "lucide-react";
import { DashboardShell } from "@/components/layout/DashboardShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState, ErrorState } from "@/components/ui/EmptyState";
import { Select } from "@/components/ui/Field";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import { useAuthGuard } from "@/lib/useAuthGuard";
import type { AIModel, AIRoute, AIFeatureKey } from "@/types";

type RoutingResponse = { routes: AIRoute[] };
type ModelsResponse = { models: AIModel[] };

export default function RoutingPage() {
  const ready = useAuthGuard();
  if (!ready) return null;

  return (
    <DashboardShell breadcrumbs={[{ label: "Settings", href: "/settings" }, { label: "AI Routing" }]}>
      <RoutingContent />
    </DashboardShell>
  );
}

function RoutingContent() {
  const toast = useToast();
  const [routes, setRoutes] = useState<AIRoute[] | null>(null);
  const [models, setModels] = useState<AIModel[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savingFeature, setSavingFeature] = useState<AIFeatureKey | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { modelId: string; fallbackModelId: string; enabled: boolean }>>({});

  const load = useCallback(async () => {
    try {
      const [routingData, modelData] = await Promise.all([
        apiFetch<RoutingResponse>("/api/ai/routing"),
        apiFetch<ModelsResponse>("/api/ai/models"),
      ]);
      setRoutes(routingData.routes);
      setModels(modelData.models);
      setDrafts(
        Object.fromEntries(
          routingData.routes.map((route) => [
            route.feature,
            {
              modelId: route.modelId ?? "",
              fallbackModelId: route.fallbackModelIds[0] ?? "",
              enabled: route.enabled,
            },
          ])
        )
      );
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load routing settings");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const enabledModels = useMemo(() => (models ?? []).filter((model) => model.enabled), [models]);
  const modelById = useMemo(() => new Map((models ?? []).map((model) => [model.id, model])), [models]);

  function updateDraft(feature: AIFeatureKey, patch: Partial<{ modelId: string; fallbackModelId: string; enabled: boolean }>) {
    setDrafts((current) => ({
      ...current,
      [feature]: {
        modelId: current[feature]?.modelId ?? "",
        fallbackModelId: current[feature]?.fallbackModelId ?? "",
        enabled: current[feature]?.enabled ?? true,
        ...patch,
      },
    }));
  }

  async function save(route: AIRoute) {
    const draft = drafts[route.feature] ?? { modelId: "", fallbackModelId: "", enabled: true };
    setSavingFeature(route.feature);
    try {
      await apiFetch(`/api/ai/routing/${route.feature}`, {
        method: "PUT",
        body: JSON.stringify({
          modelId: draft.modelId || null,
          fallbackModelIds: draft.fallbackModelId ? [draft.fallbackModelId] : [],
          enabled: draft.enabled,
        }),
      });
      toast(`${route.label} routing saved`, "success");
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Could not save route", "error");
    } finally {
      setSavingFeature(null);
    }
  }

  return (
    <>
      <PageHeader
        title="AI Routing"
        subtitle="Choose which enabled model handles each AI task, with an optional fallback."
      />

      {error && <ErrorState message={error} onRetry={load} className="mb-4" />}

      <section className="mb-5 rounded-xl border border-line bg-surface p-5">
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
            <Route size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-2xs font-semibold uppercase tracking-wider text-ink-subtle">Routing status</p>
            <p className="mt-0.5 text-lg font-semibold text-ink">
              {models === null ? "Loading models..." : `${enabledModels.length} enabled model${enabledModels.length === 1 ? "" : "s"}`}
            </p>
          </div>
          <Button size="sm" onClick={load}>
            <Shuffle size={13} />
            Refresh
          </Button>
        </div>
        <p className="mt-4 text-sm leading-relaxed text-ink-muted">
          Empty primary selection means the feature uses the active provider from AI Providers. Fallback runs only when the selected provider is unavailable.
        </p>
      </section>

      {routes === null || models === null ? (
        <div className="space-y-3">
          {Array.from({ length: 5 }).map((_, index) => (
            <Skeleton key={index} className="h-[116px] rounded-xl" />
          ))}
        </div>
      ) : routes.length === 0 ? (
        <EmptyState
          icon={<Route size={18} />}
          title="No routable AI features"
          message="The API did not return any AI features."
        />
      ) : (
        <div className="space-y-3">
          {routes.map((route) => {
            const draft = drafts[route.feature] ?? { modelId: "", fallbackModelId: "", enabled: true };
            const primary = draft.modelId ? modelById.get(draft.modelId) : null;
            const fallback = draft.fallbackModelId ? modelById.get(draft.fallbackModelId) : null;
            const saving = savingFeature === route.feature;

            return (
              <article key={route.feature} className="rounded-xl border border-line bg-surface p-4">
                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-md font-semibold text-ink">{route.label}</h2>
                      <Badge tone={draft.enabled ? "success" : "neutral"} dot>
                        {draft.enabled ? "Enabled" : "Bypass override"}
                      </Badge>
                    </div>
                    <p className="mt-1 text-sm text-ink-muted">
                      Current: <span className="font-medium text-ink">{route.resolvedModel ?? "No model resolved"}</span>
                    </p>
                  </div>
                  <label className="flex items-center gap-2 rounded-md border border-line bg-surface-raised px-2.5 py-1.5 text-sm text-ink-muted">
                    <input
                      type="checkbox"
                      checked={draft.enabled}
                      onChange={(event) => updateDraft(route.feature, { enabled: event.target.checked })}
                      className="h-3.5 w-3.5 accent-accent"
                    />
                    Override
                  </label>
                </div>

                <div className="mt-4 grid gap-3 lg:grid-cols-[1fr_1fr_auto] lg:items-end">
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-ink-muted">Primary model</label>
                    <Select
                      className="h-10"
                      value={draft.modelId}
                      disabled={!draft.enabled}
                      onChange={(event) => updateDraft(route.feature, { modelId: event.target.value })}
                    >
                      <option value="">Use active default</option>
                      {enabledModels.map((model) => (
                        <option key={model.id} value={model.id}>
                          {model.displayName} - {model.providerLabel}
                        </option>
                      ))}
                    </Select>
                    {primary && <p className="mt-1 text-xs text-ink-subtle">{primary.providerModelId}</p>}
                  </div>

                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-ink-muted">Fallback model</label>
                    <Select
                      className="h-10"
                      value={draft.fallbackModelId}
                      disabled={!draft.enabled}
                      onChange={(event) => updateDraft(route.feature, { fallbackModelId: event.target.value })}
                    >
                      <option value="">No fallback</option>
                      {enabledModels
                        .filter((model) => model.id !== draft.modelId)
                        .map((model) => (
                          <option key={model.id} value={model.id}>
                            {model.displayName} - {model.providerLabel}
                          </option>
                        ))}
                    </Select>
                    {fallback && <p className="mt-1 text-xs text-ink-subtle">{fallback.providerModelId}</p>}
                  </div>

                  <Button className="h-10" variant="primary" onClick={() => save(route)} disabled={saving}>
                    {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                    Save
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {models && enabledModels.length === 0 && (
        <div className="mt-4 flex gap-2.5 rounded-lg border border-warning-border bg-warning-soft px-4 py-3">
          <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-warning" />
          <p className="text-sm leading-relaxed text-ink-muted">
            No enabled models yet. Open <a href="/settings/models" className="font-medium text-warning">Models</a>, refresh a provider, then enable models for routing.
          </p>
        </div>
      )}
    </>
  );
}
