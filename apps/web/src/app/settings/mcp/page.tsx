"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, Loader2, PlugZap, Plus, RefreshCw, Server, Trash2, Wrench } from "lucide-react";
import { DashboardShell } from "@/components/layout/DashboardShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState, ErrorState } from "@/components/ui/EmptyState";
import { Field, Input, Select, Textarea } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import { useAuthGuard } from "@/lib/useAuthGuard";
import type { McpApprovalMode, McpServer, McpTool, McpTransport } from "@/types";

type ServersResponse = { servers: McpServer[]; enabledToolCount: number; features: string[] };
type ToolsResponse = { tools: McpTool[] };

const TRANSPORTS: McpTransport[] = ["HTTP", "STREAMABLE_HTTP", "SSE", "STDIO"];
const APPROVAL_MODES: McpApprovalMode[] = ["AUTO", "REQUIRE_APPROVAL", "DISABLED"];

function statusTone(status: string): BadgeTone {
  if (status === "CONNECTED") return "success";
  if (status === "NOT_TESTED") return "warning";
  if (status === "DISABLED") return "neutral";
  return "danger";
}

export default function McpPage() {
  const ready = useAuthGuard();
  if (!ready) return null;

  return (
    <DashboardShell breadcrumbs={[{ label: "Settings", href: "/settings" }, { label: "MCP Servers" }]}>
      <McpContent />
    </DashboardShell>
  );
}

function McpContent() {
  const toast = useToast();
  const [data, setData] = useState<ServersResponse | null>(null);
  const [toolsByServer, setToolsByServer] = useState<Record<string, McpTool[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const serverData = await apiFetch<ServersResponse>("/api/mcp/servers");
      setData(serverData);
      setError(null);
      const toolEntries = await Promise.all(
        serverData.servers.map(async (server) => {
          const response = await apiFetch<ToolsResponse>(`/api/mcp/servers/${server.id}/tools`);
          return [server.id, response.tools] as const;
        })
      );
      setToolsByServer(Object.fromEntries(toolEntries));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load MCP servers");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const enabledServers = useMemo(() => data?.servers.filter((server) => server.enabled).length ?? 0, [data]);

  async function toggleServer(server: McpServer) {
    setBusyId(server.id);
    try {
      await apiFetch(`/api/mcp/servers/${server.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !server.enabled }),
      });
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Could not update server", "error");
    } finally {
      setBusyId(null);
    }
  }

  async function testServer(server: McpServer) {
    setBusyId(server.id);
    try {
      const result = await apiFetch<{ ok: boolean; toolCount: number; latencyMs: number; error: string | null }>(
        `/api/mcp/servers/${server.id}/test`,
        { method: "POST" }
      );
      toast(
        result.ok ? `${server.name} connected with ${result.toolCount} tools` : result.error ?? "MCP test failed",
        result.ok ? "success" : "error"
      );
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "MCP test failed", "error");
    } finally {
      setBusyId(null);
    }
  }

  async function removeServer(server: McpServer) {
    if (!confirm(`Delete MCP server "${server.name}"?`)) return;
    setBusyId(server.id);
    try {
      await apiFetch(`/api/mcp/servers/${server.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Could not delete server", "error");
    } finally {
      setBusyId(null);
    }
  }

  async function updateTool(tool: McpTool, patch: Partial<Pick<McpTool, "enabled" | "approvalMode" | "allowedFeatures">>) {
    try {
      await apiFetch(`/api/mcp/tools/${tool.id}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      setToolsByServer((current) => ({
        ...current,
        [tool.serverId]: (current[tool.serverId] ?? []).map((item) =>
          item.id === tool.id ? { ...item, ...patch } : item
        ),
      }));
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Could not update tool", "error");
    }
  }

  async function bulkTools(server: McpServer, enabled: boolean) {
    setBusyId(server.id);
    try {
      await apiFetch(`/api/mcp/servers/${server.id}/tools/bulk`, {
        method: "POST",
        body: JSON.stringify({ enabled }),
      });
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Could not update tools", "error");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <PageHeader
        title="MCP Servers"
        subtitle="Connect tool servers, discover capabilities and choose what AI tasks may use."
        actions={
          <Button variant="primary" size="lg" className="h-10" onClick={() => setModalOpen(true)}>
            <Plus size={15} />
            Add Server
          </Button>
        }
      />

      {error && <ErrorState message={error} onRetry={load} className="mb-4" />}

      <section className="mb-5 rounded-xl border border-line bg-surface p-5">
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
            <PlugZap size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-2xs font-semibold uppercase tracking-wider text-ink-subtle">MCP availability</p>
            <p className="mt-0.5 text-lg font-semibold text-ink">
              {data === null ? "Loading servers..." : `${enabledServers} enabled server${enabledServers === 1 ? "" : "s"}`}
            </p>
          </div>
          {data && <Badge tone="accent">{data.enabledToolCount} enabled tools</Badge>}
          <Button size="sm" onClick={load}>
            <RefreshCw size={13} />
            Refresh
          </Button>
        </div>
      </section>

      {data === null ? (
        <div className="space-y-3">
          {Array.from({ length: 3 }).map((_, index) => (
            <Skeleton key={index} className="h-[176px] rounded-xl" />
          ))}
        </div>
      ) : data.servers.length === 0 ? (
        <EmptyState
          icon={<Server size={18} />}
          title="No MCP servers connected"
          message="Add a server, test it, then enable the tools the pipeline can use."
          action={
            <Button variant="primary" onClick={() => setModalOpen(true)}>
              <Plus size={13} />
              Add Server
            </Button>
          }
        />
      ) : (
        <div className="space-y-4">
          {data.servers.map((server) => {
            const tools = toolsByServer[server.id] ?? [];
            const busy = busyId === server.id;
            return (
              <article key={server.id} className="rounded-xl border border-line bg-surface">
                <div className="flex flex-wrap items-start gap-3 px-5 py-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-lg font-semibold text-ink">{server.name}</h2>
                      <Badge tone={statusTone(server.status)} dot>{server.status.replaceAll("_", " ")}</Badge>
                      <Badge tone={server.enabled ? "success" : "neutral"}>{server.enabled ? "Enabled" : "Disabled"}</Badge>
                    </div>
                    <p className="mt-1 truncate font-mono text-sm text-ink-muted">
                      {server.transport === "STDIO" ? `${server.command ?? ""} ${server.args.join(" ")}` : server.url}
                    </p>
                    {server.lastError && <p className="mt-2 line-clamp-2 text-sm text-danger">{server.lastError}</p>}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => testServer(server)} disabled={busy}>
                      {busy ? <Loader2 size={13} className="animate-spin" /> : <Wrench size={13} />}
                      Test
                    </Button>
                    <Button size="sm" onClick={() => toggleServer(server)} disabled={busy}>
                      <CheckCircle2 size={13} />
                      {server.enabled ? "Disable" : "Enable"}
                    </Button>
                    <Button variant="danger-ghost" size="sm" onClick={() => removeServer(server)} disabled={busy}>
                      <Trash2 size={13} />
                      Delete
                    </Button>
                  </div>
                </div>

                <div className="border-t border-line px-5 py-4">
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold text-ink">{tools.length} discovered tools</p>
                    <span className="flex-1" />
                    <Button size="sm" onClick={() => bulkTools(server, true)} disabled={busy || tools.length === 0}>
                      Enable All
                    </Button>
                    <Button size="sm" onClick={() => bulkTools(server, false)} disabled={busy || tools.length === 0}>
                      Disable All
                    </Button>
                  </div>

                  {tools.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-line bg-surface-raised px-4 py-3 text-sm text-ink-muted">
                      No tools discovered yet. Run Test after adding the server.
                    </p>
                  ) : (
                    <ul className="divide-y divide-line rounded-lg border border-line bg-surface-raised">
                      {tools.map((tool) => (
                        <li key={tool.id} className="grid gap-3 px-3 py-3 lg:grid-cols-[minmax(0,1fr)_180px_220px] lg:items-center">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="truncate font-mono text-sm font-semibold text-ink">{tool.toolName}</p>
                              {tool.sensitive && <Badge tone="warning">Sensitive</Badge>}
                              <Badge tone={tool.enabled ? "success" : "neutral"}>{tool.enabled ? "Enabled" : "Disabled"}</Badge>
                            </div>
                            {tool.description && <p className="mt-1 line-clamp-2 text-sm text-ink-muted">{tool.description}</p>}
                          </div>
                          <Select
                            value={tool.approvalMode}
                            onChange={(event) => updateTool(tool, { approvalMode: event.target.value as McpApprovalMode })}
                            className="h-9"
                            aria-label={`${tool.toolName} approval mode`}
                          >
                            {APPROVAL_MODES.map((mode) => (
                              <option key={mode} value={mode}>{mode.replaceAll("_", " ")}</option>
                            ))}
                          </Select>
                          <div className="flex flex-wrap items-center gap-2">
                            <label className="flex items-center gap-2 text-sm text-ink-muted">
                              <input
                                type="checkbox"
                                checked={tool.enabled}
                                onChange={(event) => updateTool(tool, { enabled: event.target.checked })}
                                className="h-3.5 w-3.5 accent-accent"
                              />
                              Tool enabled
                            </label>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      <ServerModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        onSaved={async () => {
          setModalOpen(false);
          await load();
        }}
      />
    </>
  );
}

function ServerModal({
  open,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<McpTransport>("HTTP");
  const [url, setUrl] = useState("");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [headers, setHeaders] = useState("");
  const [envVars, setEnvVars] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName("");
    setTransport("HTTP");
    setUrl("");
    setCommand("");
    setArgs("");
    setHeaders("");
    setEnvVars("");
    setError(null);
  }, [open]);

  function parseObject(value: string, label: string) {
    if (!value.trim()) return null;
    try {
      const parsed = JSON.parse(value);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      return parsed as Record<string, string>;
    } catch {
      throw new Error(`${label} must be a JSON object.`);
    }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await apiFetch("/api/mcp/servers", {
        method: "POST",
        body: JSON.stringify({
          name,
          transport,
          url: transport === "STDIO" ? "" : url,
          command: transport === "STDIO" ? command : "",
          args: transport === "STDIO" ? args.split(/\s+/).filter(Boolean) : [],
          headers: parseObject(headers, "Headers"),
          env: parseObject(envVars, "Environment variables"),
        }),
      });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Add MCP Server"
      description="Credentials are encrypted server-side and never returned to the browser."
      className="max-w-[720px]"
      footer={
        <>
          <Button disabled={saving} onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" type="submit" form="mcp-server-form" disabled={saving}>
            {saving && <Loader2 size={13} className="animate-spin" />}
            Save Server
          </Button>
        </>
      }
    >
      <form id="mcp-server-form" onSubmit={save} className="space-y-4">
        {error && <div className="rounded-lg border border-danger-border bg-danger-soft px-4 py-3 text-sm text-danger">{error}</div>}
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Server Name">
            <Input className="h-10" value={name} onChange={(event) => setName(event.target.value)} required placeholder="Company data tools" />
          </Field>
          <Field label="Transport">
            <Select className="h-10" value={transport} onChange={(event) => setTransport(event.target.value as McpTransport)}>
              {TRANSPORTS.map((item) => (
                <option key={item} value={item}>{item.replaceAll("_", " ")}</option>
              ))}
            </Select>
          </Field>

          {transport === "STDIO" ? (
            <>
              <Field label="Command">
                <Input className="h-10 font-mono" value={command} onChange={(event) => setCommand(event.target.value)} required placeholder="npx" />
              </Field>
              <Field label="Arguments">
                <Input className="h-10 font-mono" value={args} onChange={(event) => setArgs(event.target.value)} placeholder="-y @vendor/server" />
              </Field>
            </>
          ) : (
            <Field label="Server URL" className="md:col-span-2">
              <Input className="h-10 font-mono" value={url} onChange={(event) => setUrl(event.target.value)} required placeholder="https://example.com/mcp" />
            </Field>
          )}

          <Field label="Headers JSON" hint={'Example: {"Authorization":"Bearer ..."}'} className="md:col-span-2">
            <Textarea className="font-mono text-xs" rows={4} value={headers} onChange={(event) => setHeaders(event.target.value)} />
          </Field>
          <Field label="Environment JSON" hint={'For STDIO only, e.g. {"API_KEY":"..."}'} className="md:col-span-2">
            <Textarea className="font-mono text-xs" rows={4} value={envVars} onChange={(event) => setEnvVars(event.target.value)} />
          </Field>
        </div>
      </form>
    </Modal>
  );
}
