"use client";

import { useEffect, useState } from "react";
import { Loader2, Plug, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ErrorState } from "@/components/ui/EmptyState";
import { Field, Input, Select } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import { TestResultBanner } from "./TestResultBanner";
import type { AIProviderConfig, AIProviderName, AITestResponse } from "@/types";

const CUSTOM = "__custom__";

/** One row of GET /api/ai/models (the model registry) — only the fields this dialog needs. */
type RegistryModel = { provider: string; providerModelId: string; enabled?: boolean };

/** Model ids for one provider from the registry, enabled ones first; tolerates plain strings too. */
function modelIdsFor(rows: unknown[], provider: string): string[] {
  const ids = rows
    .map((r) =>
      typeof r === "string"
        ? { id: r, enabled: true }
        : r && typeof r === "object" && (r as RegistryModel).provider === provider
          ? { id: String((r as RegistryModel).providerModelId ?? ""), enabled: Boolean((r as RegistryModel).enabled) }
          : null
    )
    .filter((x): x is { id: string; enabled: boolean } => Boolean(x?.id));
  ids.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.id.localeCompare(b.id));
  return [...new Set(ids.map((x) => x.id))];
}

export function ProviderModal({
  open,
  onOpenChange,
  config,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: AIProviderConfig | null;
  /** Receives the saved config id so the caller can drop its stale test result. */
  onSaved: (savedId: string | null) => void;
}) {
  const toast = useToast();
  const [provider, setProvider] = useState<AIProviderName>("OPENAI");
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState("");
  const [customModel, setCustomModel] = useState("");
  const [workspaceId, setWorkspaceId] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<AITestResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isOllama = provider === "OLLAMA";
  const usingCustom = model === CUSTOM || !models.includes(model);
  const effectiveModel = usingCustom ? customModel.trim() || (model === CUSTOM ? "" : model) : model;
  /** Saved config for the provider currently selected — needed to refresh its model list from the provider. */
  const savedId = config?.id && config.provider === provider ? config.id : null;

  useEffect(() => {
    if (!open) return;
    setError(null);
    setTestResult(null);
    setApiKey("");
    setCustomModel("");
    setProvider(config?.provider ?? "OPENAI");
    setWorkspaceId(config?.workspaceId ?? "");
    setBaseUrl(config?.baseUrl ?? "");
    setModel(config?.model ?? "");
  }, [open, config]);

  // Ollama has no curated list — its models are whatever is actually pulled
  // onto that runtime, so they come straight from the local runtime instead.
  useEffect(() => {
    if (!open) return;
    if (isOllama) {
      apiFetch<{ models: { name: string }[] }>("/api/local/models")
        .then((data) => {
          const names = data.models.map((m) => m.name);
          setModels(names);
          setModel((current) =>
            current && (names.includes(current) || current === CUSTOM)
              ? current
              : config?.provider === "OLLAMA"
                ? config.model
                : (names[0] ?? "")
          );
        })
        .catch(() => setModels([]));
      return;
    }
    // Models already discovered for this provider (Settings → Models registry).
    apiFetch<{ models: unknown[] }>("/api/ai/models")
      .then((data) => {
        const names = modelIdsFor(Array.isArray(data?.models) ? data.models : [], provider);
        setModels(names);
        setModel((current) =>
          current && (names.includes(current) || current === CUSTOM)
            ? current
            : config?.provider === provider && config.model
              ? config.model
              : (names[0] ?? CUSTOM)
        );
      })
      .catch(() => setModels([]));
  }, [open, provider, isOllama, config]);

  async function fetchLive() {
    setFetching(true);
    setError(null);
    try {
      if (isOllama) {
        const data = await apiFetch<{ models: { name: string }[] }>("/api/local/models");
        const names = data.models.map((m) => m.name);
        setModels(names);
        toast(`Found ${names.length} local model${names.length === 1 ? "" : "s"}`);
        return;
      }
      if (!savedId) {
        setError("Save this provider with its API key first — then the latest models can be fetched from it.");
        return;
      }
      const data = await apiFetch<{ models: unknown[] }>(`/api/ai/providers/${savedId}/models/refresh`, {
        method: "POST",
      });
      const names = modelIdsFor(Array.isArray(data?.models) ? data.models : [], provider);
      setModels(names);
      toast(`Loaded ${names.length} models from ${provider}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not fetch models");
    } finally {
      setFetching(false);
    }
  }

  async function save(): Promise<string | null> {
    const body = {
      provider,
      model: effectiveModel,
      ...(apiKey ? { apiKey } : {}),
      ...(provider === "ANTHROPIC" && workspaceId ? { workspaceId } : {}),
      ...(isOllama && baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
    };
    const data = await apiFetch<{ provider: AIProviderConfig }>("/api/ai/providers", {
      method: "POST",
      body: JSON.stringify(body),
    });
    return data.provider.id;
  }

  /** Saves first so the key is encrypted server-side, then tests it. */
  async function saveAndTest() {
    if (!effectiveModel) {
      setError("Choose a model or enter a custom model ID");
      return;
    }
    setTesting(true);
    setError(null);
    setTestResult(null);
    try {
      const id = await save();
      const result = await apiFetch<AITestResponse>(`/api/ai/providers/${id}/test`, {
        method: "POST",
      });
      setTestResult(result);
      setApiKey("");
      onSaved(id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Test failed");
    } finally {
      setTesting(false);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!effectiveModel) {
      setError("Choose a model or enter a custom model ID");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const id = await save();
      toast("AI provider saved");
      onSaved(id);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to save configuration");
    } finally {
      setSaving(false);
    }
  }

  const busy = saving || testing;

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={config?.configured ? `Edit ${config.label}` : "Add AI Provider"}
      description="Keys are encrypted before they are stored and never sent back to the browser."
      footer={
        <>
          <Button onClick={saveAndTest} disabled={busy}>
            {testing ? (
              <>
                <Loader2 size={12} className="animate-spin" />
                Testing…
              </>
            ) : (
              <>
                <Plug size={12} />
                Test Connection
              </>
            )}
          </Button>
          <span className="flex-1" />
          <Button onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="ai-provider-form" disabled={busy}>
            {saving ? (
              <>
                <Loader2 size={12} className="animate-spin" />
                Saving…
              </>
            ) : (
              "Save Configuration"
            )}
          </Button>
        </>
      }
    >
      <form id="ai-provider-form" onSubmit={onSubmit} className="space-y-4">
        {error && <ErrorState message={error} />}
        {testResult && <TestResultBanner result={testResult} />}

        <Field label="Provider" htmlFor="ai-provider">
          <Select
            id="ai-provider"
            className="h-10"
            value={provider}
            disabled={Boolean(config?.configured)}
            onChange={(e) => setProvider(e.target.value as AIProviderName)}
          >
            <option value="OPENAI">OpenAI</option>
            <option value="ANTHROPIC">Anthropic</option>
            <option value="GOOGLE">Google Gemini</option>
            <option value="OLLAMA">Ollama (Local)</option>
          </Select>
        </Field>

        {isOllama ? (
          <Field
            label="Base URL"
            htmlFor="ai-base-url"
            hint="Inside Docker this is the service name, not localhost — localhost inside a container is the container itself."
          >
            <Input
              id="ai-base-url"
              className="h-10 font-mono"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="http://ollama:11434"
            />
          </Field>
        ) : (
          <Field
            label="API Key"
            htmlFor="ai-key"
            hint={
              config?.configured
                ? `Currently ${config.apiKeyMasked}. Leave blank to keep it unchanged.`
                : "Stored encrypted with AES-256-GCM."
            }
          >
            <Input
              id="ai-key"
              className="h-10 font-mono"
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={config?.configured ? "••••••••••••••••" : "sk-…"}
            />
          </Field>
        )}

        <Field
          label="Model"
          htmlFor="ai-model"
          hint={isOllama && models.length === 0 ? "No models pulled onto this runtime yet — pull one from Settings → Local AI, or enter a custom model ID below." : undefined}
        >
          <div className="flex gap-2">
            <Select
              id="ai-model"
              className="h-10 flex-1"
              value={usingCustom ? CUSTOM : model}
              onChange={(e) => setModel(e.target.value)}
            >
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
              <option value={CUSTOM}>Custom model ID…</option>
            </Select>
            <Button type="button" className="h-10 shrink-0" onClick={fetchLive} disabled={fetching}>
              {fetching ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <RefreshCw size={13} />
              )}
              <span className="hidden sm:inline">{isOllama ? "Refresh" : "Fetch latest"}</span>
            </Button>
          </div>
        </Field>

        {usingCustom && (
          <Field
            label="Custom Model ID"
            htmlFor="ai-custom-model"
            hint="Use this for a model released after this list was built."
          >
            <Input
              id="ai-custom-model"
              className="h-10 font-mono"
              value={customModel || (model === CUSTOM ? "" : model)}
              onChange={(e) => setCustomModel(e.target.value)}
              placeholder="e.g. gpt-5.6"
            />
          </Field>
        )}

        {provider === "ANTHROPIC" && (
          <Field
            label="Workspace ID"
            htmlFor="ai-workspace"
            hint="Required only for identity-linked Anthropic keys."
          >
            <Input
              id="ai-workspace"
              className="h-10 font-mono"
              value={workspaceId}
              onChange={(e) => setWorkspaceId(e.target.value)}
              placeholder="wrkspc_…"
            />
          </Field>
        )}
      </form>
    </Modal>
  );
}
