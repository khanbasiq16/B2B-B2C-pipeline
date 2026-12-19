"use client";

import { useState } from "react";
import { AlertTriangle, Check, ChevronRight, HelpCircle } from "lucide-react";
import { cn } from "@/lib/cn";
import type { AIDiagnostics, DiagnosticState } from "@/types";

const ICON: Record<DiagnosticState, React.ReactNode> = {
  pass: <Check size={12} className="text-success" />,
  fail: <AlertTriangle size={12} className="text-danger" />,
  unknown: <HelpCircle size={12} className="text-ink-subtle" />,
};

const LABEL: Record<DiagnosticState, string> = {
  pass: "OK",
  fail: "Failed",
  unknown: "Not checked",
};

const ROWS: { key: keyof AIDiagnostics; label: string }[] = [
  { key: "authentication", label: "Authentication" },
  { key: "modelAccess", label: "Model Access" },
  { key: "billing", label: "Billing / Quota" },
  { key: "configuration", label: "Configuration" },
];

/**
 * Per-check breakdown from the last connection test. "Not checked" is shown
 * honestly whenever the provider gave us no way to determine a result — we
 * never imply a check passed without evidence.
 */
export function ProviderDiagnostics({ diagnostics }: { diagnostics: AIDiagnostics }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
      {ROWS.map((row) => {
        const state = diagnostics[row.key] ?? "unknown";
        return (
          <div key={row.key} className="min-w-0">
            <dt className="text-2xs font-medium uppercase tracking-wider text-ink-subtle">
              {row.label}
            </dt>
            <dd className="mt-1 flex items-center gap-1.5">
              {ICON[state]}
              <span
                className={cn(
                  "truncate text-sm",
                  state === "pass" ? "text-ink" : state === "fail" ? "text-danger" : "text-ink-subtle"
                )}
              >
                {LABEL[state]}
              </span>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/** Raw provider payload, hidden until asked for — never shown in the card body. */
export function TechnicalDetails({ details }: { details: string }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="inline-flex items-center gap-1 text-sm font-medium text-ink-muted transition-colors hover:text-ink"
      >
        <ChevronRight
          size={12}
          className={cn("transition-transform duration-200", open && "rotate-90")}
        />
        {open ? "Hide technical details" : "View technical details"}
      </button>
      {open && (
        <pre className="scroll-thin mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-surface px-3 py-2.5 font-mono text-xs leading-relaxed text-ink-muted">
          {details}
        </pre>
      )}
    </div>
  );
}
