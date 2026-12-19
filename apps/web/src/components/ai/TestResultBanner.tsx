import { AlertTriangle, Check } from "lucide-react";
import { cn } from "@/lib/cn";
import { ProviderDiagnostics, TechnicalDetails } from "./ProviderDiagnostics";
import type { AITestResponse } from "@/types";

/**
 * Shows the real, normalized outcome of a connection test — never a generic
 * "something went wrong".
 */
export function TestResultBanner({ result }: { result: AITestResponse }) {
  return (
    <div
      className={cn(
        "flex items-start gap-3 rounded-lg border px-4 py-3",
        result.ok ? "border-success-border bg-success-soft" : "border-danger-border bg-danger-soft"
      )}
    >
      <span className="mt-0.5 shrink-0">
        {result.ok ? (
          <Check size={15} className="text-success" />
        ) : (
          <AlertTriangle size={15} className="text-danger" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className={cn("text-md font-semibold", result.ok ? "text-success" : "text-danger")}>
          {result.ok ? "Connection Successful" : "Connection Failed"}
        </p>

        {result.ok ? (
          <dl className="mt-1.5 space-y-0.5 text-sm text-ink-muted">
            <Row label="Provider" value={result.label} />
            <Row label="Model" value={result.model} />
            <Row label="Response time" value={`${result.responseTime}ms`} />
          </dl>
        ) : (
          <>
            <p className="mt-1 text-md text-ink">{result.message ?? "Request failed"}</p>
            {result.explanation && (
              <p className="mt-1 text-sm leading-relaxed text-ink-muted">{result.explanation}</p>
            )}
            {result.code && (
              <p className="mt-1.5 font-mono text-xs text-ink-subtle">
                {result.code}
                {result.httpStatus ? ` · HTTP ${result.httpStatus}` : ""}
              </p>
            )}
          </>
        )}

        <div className="mt-3 border-t border-line/60 pt-3">
          <ProviderDiagnostics diagnostics={result.diagnostics} />
        </div>

        {result.technicalDetails && <TechnicalDetails details={result.technicalDetails} />}
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <dt className="text-ink-subtle">{label}:</dt>
      <dd className="min-w-0 truncate text-ink">{value}</dd>
    </div>
  );
}
