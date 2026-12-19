"use client";

import { useState } from "react";
import { KeyRound, Loader2, Lock, Plug, Send, Server, Settings2 } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ErrorState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import type { SmtpStatus } from "@/types";

interface TestResult {
  ok: boolean;
  accepted?: string[];
  rejected?: string[];
  response?: string;
}

export function SmtpCard({
  smtp,
  onRefresh,
  onManage,
}: {
  smtp: SmtpStatus | null;
  onRefresh: () => Promise<void>;
  onManage?: () => void;
}) {
  const toast = useToast();
  const [recipient, setRecipient] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function sendTest(e: React.FormEvent) {
    e.preventDefault();
    setSending(true);
    setError(null);
    try {
      const result = await apiFetch<TestResult>("/api/smtp/test", {
        method: "POST",
        body: JSON.stringify({ recipient }),
      });
      if (result.rejected?.length) {
        setError(`SMTP rejected: ${result.rejected.join(", ")}`);
        toast("SMTP rejected the recipient", "error");
      } else {
        toast(`Test email accepted for ${result.accepted?.join(", ") || recipient}`);
        setRecipient("");
      }
      await onRefresh();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : "Failed to send test email";
      setError(message);
      toast(message, "error");
    } finally {
      setSending(false);
    }
  }

  const tone = smtp === null ? "neutral" : smtp.ok ? "success" : smtp.configured ? "warning" : "danger";
  const label =
    smtp === null ? "CHECKING" : smtp.ok ? "CONNECTED" : smtp.configured ? "CHECK FAILED" : "NOT CONFIGURED";

  return (
    <section className="rounded-xl border border-line bg-surface">
      <div className="flex flex-wrap items-center gap-3 px-5 py-4">
        <h2 className="text-lg font-semibold tracking-tight text-ink">SMTP Connection</h2>
        <Badge tone={tone} dot pulse={smtp === null}>
          {label}
        </Badge>
        <span className="flex-1" />
        {onManage && (
          <Button size="lg" className="h-10" onClick={onManage}>
            <Settings2 size={14} />
            Manage SMTP
          </Button>
        )}
      </div>

      <div className="grid gap-px border-t border-line bg-line lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div className="grid grid-cols-2 gap-4 bg-surface p-5">
          <SmtpField
            icon={<Server size={14} />}
            label="Host"
            value={smtp === null ? null : smtp.hostConfigured ? "Set" : "Missing"}
            ok={smtp?.hostConfigured}
          />
          <SmtpField
            icon={<KeyRound size={14} />}
            label="Auth"
            value={smtp === null ? null : smtp.authConfigured ? "Set" : "Missing"}
            ok={smtp?.authConfigured}
          />
          <SmtpField
            icon={<Plug size={14} />}
            label="Port"
            value={smtp === null ? null : String(smtp.port)}
            ok
          />
          <SmtpField
            icon={<Lock size={14} />}
            label="Secure"
            value={smtp === null ? null : smtp.secure ? "Yes (TLS)" : "No (STARTTLS)"}
            ok
          />
        </div>

        <div className="bg-surface p-5">
          <h3 className="text-md font-semibold text-ink">Test Your SMTP</h3>
          <p className="mt-1 text-sm text-ink-muted">
            Send a test email to verify your SMTP configuration.
          </p>
          <form onSubmit={sendTest} className="mt-4 flex flex-col gap-2 sm:flex-row">
            <input
              type="email"
              required
              value={recipient}
              onChange={(e) => setRecipient(e.target.value)}
              placeholder="you@example.com"
              aria-label="Test recipient email"
              className={cn(
                "h-10 min-w-0 flex-1 rounded-lg border border-line bg-surface-raised px-3 text-md text-ink",
                "transition-colors placeholder:text-ink-subtle hover:border-line-strong focus:border-accent focus:outline-none"
              )}
            />
            <Button type="submit" variant="primary" size="lg" className="h-10 shrink-0" disabled={sending}>
              {sending ? (
                <>
                  <Loader2 size={13} className="animate-spin" />
                  Sending…
                </>
              ) : (
                <>
                  <Send size={13} />
                  Send Test Email
                </>
              )}
            </Button>
          </form>
          {error && <ErrorState message={error} className="mt-3" />}
          {smtp?.lastError && !error && <ErrorState message={smtp.lastError} className="mt-3" />}
        </div>
      </div>
    </section>
  );
}

function SmtpField({
  icon,
  label,
  value,
  ok,
}: {
  icon: React.ReactNode;
  label: string;
  value: string | null;
  ok?: boolean;
}) {
  return (
    <div className="flex items-center gap-2.5">
      <span
        className={cn(
          "flex h-9 w-9 shrink-0 items-center justify-center rounded-full border",
          ok === false
            ? "border-danger-border bg-danger-soft text-danger"
            : "border-line bg-surface-raised text-ink-muted"
        )}
      >
        {icon}
      </span>
      <div className="min-w-0">
        <p className="text-sm text-ink-subtle">{label}</p>
        {value === null ? (
          <Skeleton className="mt-1 h-3 w-14" />
        ) : (
          <p className={cn("truncate text-md font-medium", ok === false ? "text-danger" : "text-ink")}>
            {value}
          </p>
        )}
      </div>
    </div>
  );
}
