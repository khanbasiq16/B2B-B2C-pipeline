"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  FolderOpen,
  HardDrive,
  Loader2,
  RefreshCw,
  Server,
  Trash2,
  Zap,
} from "lucide-react";
import { DashboardShell } from "@/components/layout/DashboardShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState, ErrorState } from "@/components/ui/EmptyState";
import { Field, Input } from "@/components/ui/Field";
import { ConfirmDialog, Modal } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import { CopyButton } from "@/components/ui/CopyButton";
import { ModelDownloads } from "@/components/localAI/ModelDownloads";
import { formatRelative } from "@/lib/format";
import { useAuthGuard } from "@/lib/useAuthGuard";
import type { LocalAIStatus, LocalModel } from "@/types";

export default function LocalAIPage() {
  const ready = useAuthGuard();
  if (!ready) return null;
  return (
    <DashboardShell breadcrumbs={[{ label: "Settings", href: "/settings" }, { label: "Local AI" }]}>
      <LocalAIContent />
    </DashboardShell>
  );
}

function formatSize(bytes: number | null): string {
  if (bytes == null) return "Size not reported";
  const gb = bytes / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${(bytes / 1024 ** 2).toFixed(0)} MB`;
}

function LocalAIContent() {
  const toast = useToast();
  const [status, setStatus] = useState<LocalAIStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [pullOpen, setPullOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<LocalModel | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [busyModel, setBusyModel] = useState<string | null>(null);
  const [pullsKey, setPullsKey] = useState(0);

  const load = useCallback(async (opts: { silent?: boolean } = {}) => {
    try {
      setStatus(await apiFetch<LocalAIStatus>("/api/local/status"));
      setError(null);
    } catch (err) {
      if (!opts.silent) setError(err instanceof ApiError ? err.message : "Failed to load local AI status");
    }
  }, []);

  useEffect(() => {
    load();
    // The runtime may still be starting; poll until it comes up.
    const id = setInterval(() => load({ silent: true }), 10_000);
    return () => clearInterval(id);
  }, [load]);

  async function refresh() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  /** Points the saved OLLAMA provider row at a different installed model. */
  async function useModel(model: LocalModel) {
    setBusyModel(model.name);
    try {
      await apiFetch("/api/ai/providers", {
        method: "POST",
        body: JSON.stringify({
          provider: "OLLAMA",
          model: model.name,
          baseUrl: status?.runtime.baseUrl,
        }),
      });
      toast(`${model.name} is now the selected local model`);
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Could not select model", "error");
    } finally {
      setBusyModel(null);
    }
  }

  async function testModel() {
    if (!status?.providerConfigId) return;
    setBusyModel(status.selectedModel);
    try {
      const result = await apiFetch<{ ok: boolean; message: string | null; responseTime: number }>(
        `/api/ai/providers/${status.providerConfigId}/test`,
        { method: "POST" }
      );
      toast(
        result.ok ? `Local inference working (${result.responseTime}ms)` : (result.message ?? "Test failed"),
        result.ok ? "success" : "error"
      );
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Test failed", "error");
    } finally {
      setBusyModel(null);
    }
  }

  async function removeModel() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/local/models/${encodeURIComponent(deleteTarget.name)}`, { method: "DELETE" });
      toast(`${deleteTarget.name} removed`);
      setDeleteTarget(null);
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Could not delete model", "error");
    } finally {
      setDeleting(false);
    }
  }

  const runtime = status?.runtime;
  const recommendedModel =
    status?.recommendedModel
      ? status.models.find((model) => model.name === status.recommendedModel) ?? null
      : null;
  const selectedModel =
    status?.selectedModel
      ? status.models.find((model) => model.name === status.selectedModel) ?? null
      : null;
  const showFastSwitch =
    Boolean(recommendedModel && status?.selectedModel && recommendedModel.name !== status.selectedModel);

  return (
    <>
      <PageHeader
        title="Local AI"
        subtitle="Run AI models on your own infrastructure. No API key, and no data leaves this machine."
        actions={
          <>
            <Button size="lg" className="h-10" onClick={refresh} disabled={refreshing}>
              {refreshing ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
              Refresh
            </Button>
            <Button
              size="lg"
              variant="primary"
              className="h-10"
              onClick={() => setPullOpen(true)}
              disabled={!runtime?.reachable}
            >
              <Download size={14} />
              Pull Model
            </Button>
          </>
        }
      />

      {error && <ErrorState message={error} onRetry={() => load()} className="mb-4" />}

      <section className="mb-6 rounded-xl border border-line bg-surface">
        <div className="flex flex-wrap items-center gap-3 px-5 py-4">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
            <Server size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold tracking-tight text-ink">Ollama</h2>
            <p className="truncate font-mono text-sm text-ink-subtle">
              {runtime?.baseUrl ?? "…"}
            </p>
          </div>
          {status === null ? (
            <Skeleton className="h-6 w-24 rounded" />
          ) : runtime?.reachable ? (
            <Badge tone="success" dot>
              CONNECTED
            </Badge>
          ) : (
            <Badge tone="danger" dot>
              OFFLINE
            </Badge>
          )}
        </div>

        {status && !runtime?.reachable && (
          <div className="border-t border-line px-5 py-4">
            <div className="flex gap-2.5 rounded-lg border border-danger-border bg-danger-soft px-4 py-3">
              <AlertTriangle size={15} className="mt-0.5 shrink-0 text-danger" />
              <div className="min-w-0 text-sm leading-relaxed text-ink-muted">
                <p className="font-medium text-danger">Local AI unavailable</p>
                <p className="mt-1">{runtime?.error}</p>
                <p className="mt-2">
                  Start it with <code className="rounded bg-surface-hover px-1 py-0.5 font-mono text-xs text-ink">docker compose up -d ollama</code>.
                  It can take a minute to become ready after starting.
                </p>
              </div>
            </div>
          </div>
        )}

        <dl className="grid grid-cols-2 gap-px border-t border-line bg-line sm:grid-cols-4">
          <Cell label="Runtime" value={runtime?.version ? `Ollama ${runtime.version}` : "Ollama"} />
          <Cell label="Installed Models" value={status ? String(status.models.length) : "…"} />
          <Cell
            label="Selected Model"
            value={status?.selectedModel ?? "None selected"}
            mono={Boolean(status?.selectedModel)}
          />
          <Cell
            label="External API Charge"
            value="None"
            hint="Runs on your hardware — no per-request API billing."
          />
        </dl>

        {status && (
          <p className="border-t border-line px-5 py-3 text-sm text-ink-subtle">
            Timeout {Math.round(status.limits.timeoutMs / 1000)}s · max{" "}
            {status.limits.maxConcurrency} concurrent generations. Requests beyond that queue
            rather than overloading the runtime.
          </p>
        )}
      </section>

      {status && runtime?.reachable && showFastSwitch && recommendedModel && (
        <section className="mb-6 flex flex-wrap items-center gap-3 rounded-xl border border-warning-border bg-warning-soft px-5 py-4">
          <AlertTriangle size={16} className="shrink-0 text-warning" />
          <div className="min-w-0 flex-1">
            <p className="font-medium text-ink">Selected model is slow for bulk lead generation</p>
            <p className="mt-1 text-sm leading-relaxed text-ink-muted">
              {selectedModel?.name ?? status.selectedModel} is better for quality checks, but {recommendedModel.name} will respond much faster on local hardware.
            </p>
          </div>
          <Button onClick={() => useModel(recommendedModel)} disabled={busyModel !== null}>
            {busyModel === recommendedModel.name ? <Loader2 size={13} className="animate-spin" /> : <Zap size={13} />}
            Use Faster Model
          </Button>
        </section>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold tracking-tight text-ink">Installed Models</h2>
        <span className="flex-1" />
        {status?.providerConfigId && status.selectedModel && (
          <Button size="lg" className="h-10" onClick={testModel} disabled={busyModel !== null}>
            {busyModel === status.selectedModel ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <Zap size={13} />
            )}
            Test Selected
          </Button>
        )}
      </div>

      <div className="overflow-clip rounded-xl border border-line bg-surface">
        {status === null ? (
          <div className="space-y-px">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-[68px]" />
            ))}
          </div>
        ) : status.models.length === 0 ? (
          <EmptyState
            icon={<HardDrive size={18} />}
            title={runtime?.reachable ? "No models installed yet" : "Runtime offline"}
            message={
              runtime?.reachable
                ? "Pull a model to get started. Nothing is downloaded automatically — local models can be several GB."
                : "Start the Ollama container, then pull a model."
            }
            action={
              runtime?.reachable ? (
                <Button variant="primary" onClick={() => setPullOpen(true)}>
                  <Download size={14} />
                  Pull Model
                </Button>
              ) : undefined
            }
          />
        ) : (
          <ul className="divide-y divide-line">
            {status.models.map((model) => {
              const selected = model.name === status.selectedModel;
              return (
                <li key={model.name} className="flex flex-wrap items-center gap-3 px-4 py-3.5">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-raised text-ink-muted">
                    <Cpu size={15} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-mono text-md text-ink">{model.name}</p>
                    <p className="mt-0.5 truncate text-sm text-ink-subtle">
                      {[
                        formatSize(model.sizeBytes),
                        model.parameterSize,
                        model.quantization,
                        model.modifiedAt ? `updated ${formatRelative(model.modifiedAt)}` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    {model.files?.blobPath && (
                      <p className="mt-0.5 flex min-w-0 items-center gap-1 font-mono text-xs text-ink-subtle" title="Model weights inside the Ollama container">
                        <FolderOpen size={11} className="shrink-0" />
                        <span className="truncate">{model.files.blobPath}</span>
                        <CopyButton value={model.files.blobPath} label="Copy file path" />
                      </p>
                    )}
                  </div>

                  <Badge tone="info">LOCAL</Badge>
                  {model.name === status.recommendedModel && <Badge tone="success">FAST PICK</Badge>}
                  {model.name === status.selectedModel && status.selectedModelIsHeavy && <Badge tone="warning">HEAVY</Badge>}
                  {selected ? (
                    <Badge tone="accent" dot>
                      SELECTED
                    </Badge>
                  ) : (
                    <Badge tone="neutral">Ready</Badge>
                  )}

                  {!selected && (
                    <Button size="sm" onClick={() => useModel(model)} disabled={busyModel !== null}>
                      {busyModel === model.name ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <CheckCircle2 size={12} />
                      )}
                      Use Model
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="danger-ghost"
                    onClick={() => setDeleteTarget(model)}
                    aria-label={`Delete ${model.name}`}
                  >
                    <Trash2 size={12} />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <ModelDownloads refreshKey={pullsKey} onInstalled={() => load({ silent: true })} />

      {status?.storage && <StorageCard storage={status.storage} />}

      <PullModelModal
        open={pullOpen}
        onOpenChange={setPullOpen}
        onStarted={() => setPullsKey((k) => k + 1)}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title="Delete local model?"
        destructive
        loading={deleting}
        confirmLabel="Delete model"
        message={
          <>
            <strong className="text-ink">{deleteTarget?.name}</strong> ({formatSize(deleteTarget?.sizeBytes ?? null)})
            will be removed from this machine. You can pull it again later, which means
            re-downloading it.
          </>
        }
        onConfirm={removeModel}
      />
    </>
  );
}

function Cell({
  label,
  value,
  mono,
  hint,
}: {
  label: string;
  value: string;
  mono?: boolean;
  hint?: string;
}) {
  return (
    <div className="min-w-0 bg-surface px-4 py-3">
      <dt className="text-2xs font-medium uppercase tracking-wider text-ink-subtle">{label}</dt>
      <dd className={`mt-1.5 truncate text-md text-ink ${mono ? "font-mono text-sm" : ""}`}>{value}</dd>
      {hint && <p className="mt-1 text-sm text-ink-subtle">{hint}</p>}
    </div>
  );
}

function StorageCard({ storage }: { storage: NonNullable<LocalAIStatus["storage"]> }) {
  const rows: { label: string; value: string | null; hint: string }[] = [
    { label: "Inside the Ollama container", value: storage.containerPath, hint: "blobs/ = model weights (sha256-… files), manifests/ = model names and tags" },
    { label: "Windows (Docker Desktop) — paste in File Explorer", value: storage.hostPath ?? storage.windowsPath, hint: storage.hostPath ? "Set with OLLAMA_MODELS_HOST_PATH" : "Docker Desktop keeps volumes inside its WSL disk; this path opens them from Windows" },
    { label: "Docker volume", value: storage.volume, hint: storage.dockerVolumePath ? `Linux path inside Docker: ${storage.dockerVolumePath}` : "Pulled models survive docker compose down; docker compose down -v deletes them" },
  ];
  return (
    <section className="mt-6 rounded-xl border border-line bg-surface">
      <div className="flex items-center gap-2 px-5 py-4">
        <FolderOpen size={16} className="text-accent" />
        <h2 className="text-lg font-semibold tracking-tight text-ink">Model file location</h2>
      </div>
      <dl className="divide-y divide-line border-t border-line">
        {rows
          .filter((r) => r.value)
          .map((r) => (
            <div key={r.label} className="px-5 py-3">
              <dt className="text-2xs font-medium uppercase tracking-wider text-ink-subtle">{r.label}</dt>
              <dd className="mt-1 flex min-w-0 items-center gap-1.5">
                <code className="min-w-0 truncate font-mono text-sm text-ink">{r.value}</code>
                <CopyButton value={r.value!} label="Copy path" />
              </dd>
              <p className="mt-0.5 text-xs text-ink-subtle">{r.hint}</p>
            </div>
          ))}
      </dl>
    </section>
  );
}

/**
 * Starts a model download on the server. Progress, speed, retries and the log are shown
 * in the Downloads section, so the dialog closes at once and the download survives a
 * closed tab or a dropped browser connection.
 */
function PullModelModal({
  open,
  onOpenChange,
  onStarted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStarted: () => void;
}) {
  const toast = useToast();
  const [model, setModel] = useState("");
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const normalizedModel = model.trim();
  const modelSuggestion =
    /^qwen3[.\-_]?8/i.test(normalizedModel)
      ? "Ollama uses qwen3:8b, not qwen3.8-max."
      : /^[\w.-]+\.\d+[bB]/.test(normalizedModel)
        ? "Use a colon before the size, for example qwen3:8b."
        : null;
  const quickModels = ["llama3.2:1b", "qwen2.5:1.5b", "qwen3:8b"];

  useEffect(() => {
    if (!open) {
      setModel("");
      setStarting(false);
      setFailure(null);
    }
  }, [open]);

  async function pull(e: React.FormEvent) {
    e.preventDefault();
    const name = normalizedModel;
    if (!name) return;
    setStarting(true);
    setFailure(null);
    try {
      await apiFetch("/api/local/models/pull", { method: "POST", body: JSON.stringify({ model: name }) });
      toast(`Downloading ${name} — progress is shown under Downloads`);
      onStarted();
      onOpenChange(false);
    } catch (err) {
      setFailure(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setStarting(false);
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Pull Model"
      description="Downloads a model onto this machine from the Ollama library. The download runs on the server; you can close this page."
      footer={
        <>
          <span className="flex-1" />
          <Button onClick={() => onOpenChange(false)} disabled={starting}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="pull-model-form" disabled={starting || !model.trim()}>
            {starting ? (
              <>
                <Loader2 size={12} className="animate-spin" />
                Starting…
              </>
            ) : (
              "Download Model"
            )}
          </Button>
        </>
      }
    >
      <form id="pull-model-form" onSubmit={pull} className="space-y-4">
        <Field
          label="Model name"
          htmlFor="pull-model"
          hint="For this pipeline on CPU, start with llama3.2:1b or qwen2.5:1.5b. Larger 7B/8B models are much slower."
        >
          <Input
            id="pull-model"
            className="h-10 font-mono"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="llama3.2:1b"
            disabled={starting}
            required
          />
        </Field>

        <div className="flex flex-wrap gap-2">
          {quickModels.map((name) => (
            <Button key={name} type="button" size="sm" variant="ghost" onClick={() => setModel(name)} disabled={starting}>
              {name}
            </Button>
          ))}
        </div>

        {modelSuggestion && (
          <div className="rounded-lg border border-warning-border bg-warning-soft px-4 py-3 text-sm leading-relaxed text-warning">
            {modelSuggestion}
          </div>
        )}

        <div className="flex gap-2.5 rounded-lg border border-warning-border bg-warning-soft px-4 py-3">
          <AlertTriangle size={15} className="mt-0.5 shrink-0 text-warning" />
          <p className="text-sm leading-relaxed text-ink-muted">
            Local models are large — commonly several GB. Make sure this machine has the disk space
            and memory to run the size you pick. Larger models need considerably more RAM.
          </p>
        </div>

        {failure && <ErrorState message={failure} />}
      </form>
    </Modal>
  );
}
