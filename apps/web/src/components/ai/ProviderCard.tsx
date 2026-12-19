"use client";

import { Bot, CheckCircle2, KeyRound, Loader2, Pencil, Plug, Server, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { cn } from "@/lib/cn";
import { formatRelative } from "@/lib/format";
import { AI_STATUS_LABEL, AI_STATUS_TONE } from "./aiStatus";
import { ProviderDiagnostics } from "./ProviderDiagnostics";
import { TestResultBanner } from "./TestResultBanner";
import type { AIProviderConfig, AITestResponse } from "@/types";

const PROVIDER_ICON: Record<string, React.ReactNode> = {
  OPENAI: <Sparkles size={18} />,
  ANTHROPIC: <Bot size={18} />,
  GOOGLE: <Plug size={18} />,
  OLLAMA: <Server size={18} />,
};

export function ProviderCard({
  config,
  testing,
  testResult,
  onTest,
  onEdit,
  onActivate,
}: {
  config: AIProviderConfig;
  testing: boolean;
  testResult: AITestResponse | null;
  onTest: (config: AIProviderConfig) => void;
  onEdit: (config: AIProviderConfig) => void;
  onActivate: (config: AIProviderConfig) => void;
}) {
  return (
    <article
      className={cn(
        "rounded-xl border bg-surface transition-colors",
        config.isActive ? "border-accent-border" : "border-line hover:border-line-strong"
      )}
    >
      <div className="flex flex-wrap items-center gap-3 px-5 py-4">
        <span
          className={cn(
            "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl",
            config.isActive ? "bg-accent-soft text-accent" : "bg-surface-raised text-ink-muted"
          )}
        >
          {PROVIDER_ICON[config.provider]}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-lg font-semibold tracking-tight text-ink">{config.label}</h3>
          <p className="mt-0.5 text-sm text-ink-subtle">
            {config.configured ? "Configured" : "Not configured"}
          </p>
        </div>
        {config.isActive ? (
          <Badge tone="accent" dot>
            ACTIVE
          </Badge>
        ) : (
          <Badge tone="neutral">INACTIVE</Badge>
        )}
      </div>

      <dl className="grid grid-cols-2 gap-px border-y border-line bg-line sm:grid-cols-4">
        <Cell label="API Key">
          {config.apiKeyMasked ? (
            <span className="flex items-center gap-1.5 font-mono text-sm">
              <KeyRound size={11} className="shrink-0 text-ink-subtle" />
              <span className="truncate">{config.apiKeyMasked}</span>
            </span>
          ) : config.requiresApiKey ? (
            <span className="text-ink-subtle">Not set</span>
          ) : (
            <span className="text-ink-subtle">No key required</span>
          )}
        </Cell>
        <Cell label="Model">
          {config.model ? (
            <span className="truncate font-mono text-sm">{config.model}</span>
          ) : (
            <span className="text-ink-subtle">None selected</span>
          )}
        </Cell>
        <Cell label="Status">
          <Badge tone={AI_STATUS_TONE[config.status]} dot>
            {AI_STATUS_LABEL[config.status]}
          </Badge>
        </Cell>
        <Cell label="Last Tested">
          <span className="truncate text-sm">
            {config.lastTestedAt ? formatRelative(config.lastTestedAt) : "Never"}
          </span>
        </Cell>
      </dl>

      {config.lastError && !testResult && (
        <div className="border-b border-line px-5 py-3.5">
          <p className="text-md font-medium text-danger">
            {AI_STATUS_LABEL[config.status]}
          </p>
          <p className="mt-1 text-sm leading-relaxed text-ink-muted">{config.lastError}</p>
          {config.lastErrorCode && (
            <p className="mt-1.5 font-mono text-xs text-ink-subtle">{config.lastErrorCode}</p>
          )}
          {config.diagnostics && (
            <div className="mt-3 border-t border-line pt-3">
              <ProviderDiagnostics diagnostics={config.diagnostics} />
            </div>
          )}
        </div>
      )}

      {testResult && (
        <div className="border-b border-line p-5">
          <TestResultBanner result={testResult} />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 px-5 py-3.5">
        <Button
          size="lg"
          className="h-10"
          disabled={!config.configured || testing}
          onClick={() => onTest(config)}
        >
          {testing ? (
            <>
              <Loader2 size={13} className="animate-spin" />
              Testing…
            </>
          ) : (
            <>
              <Plug size={13} />
              Test Connection
            </>
          )}
        </Button>

        <Button size="lg" className="h-10" onClick={() => onEdit(config)}>
          <Pencil size={13} />
          {config.configured ? "Edit" : "Configure"}
        </Button>

        <span className="flex-1" />

        {config.configured && !config.isActive && (
          <Tooltip
            content={
              config.canActivate
                ? ""
                : `Cannot activate while status is ${AI_STATUS_LABEL[config.status]} — fix the configuration first.`
            }
          >
            <span>
              <Button
                variant="primary"
                size="lg"
                className="h-10"
                disabled={!config.canActivate}
                onClick={() => onActivate(config)}
              >
                <CheckCircle2 size={13} />
                Set Active
              </Button>
            </span>
          </Tooltip>
        )}
      </div>
    </article>
  );
}

function Cell({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 bg-surface px-4 py-3">
      <dt className="text-2xs font-medium uppercase tracking-wider text-ink-subtle">{label}</dt>
      <dd className="mt-1.5 min-w-0 truncate text-md text-ink">{children}</dd>
    </div>
  );
}
