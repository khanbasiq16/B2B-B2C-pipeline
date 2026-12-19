import { cn } from "@/lib/cn";

export function EmptyState({
  icon,
  title,
  message,
  action,
  className,
}: {
  icon?: React.ReactNode;
  title: string;
  message?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center justify-center px-6 py-14 text-center", className)}>
      {icon && (
        <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-surface-raised text-ink-subtle">
          {icon}
        </div>
      )}
      <p className="text-md font-semibold text-ink">{title}</p>
      {message && <p className="mt-1.5 max-w-sm text-base leading-relaxed text-ink-muted">{message}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function ErrorState({
  message,
  onRetry,
  className,
}: {
  message: string;
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-3 rounded-lg border border-danger-border bg-danger-soft px-4 py-3",
        className
      )}
    >
      <p className="min-w-0 flex-1 text-base text-danger">{message}</p>
      {onRetry && (
        <button
          onClick={onRetry}
          className="rounded-md border border-danger-border px-2.5 py-1 text-sm font-medium text-danger transition-colors hover:bg-danger/10"
        >
          Retry
        </button>
      )}
    </div>
  );
}
