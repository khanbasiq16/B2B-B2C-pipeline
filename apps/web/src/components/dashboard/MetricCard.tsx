import { Skeleton } from "@/components/ui/Skeleton";
import { cn } from "@/lib/cn";

export type MetricTone = "emerald" | "violet" | "blue" | "red" | "teal" | "amber";

/**
 * Only the icon and the badge carry the tone — the card surface stays neutral
 * so a row of six of them still reads as one table of numbers.
 */
const TONES: Record<MetricTone, { icon: string; badge: string }> = {
  emerald: { icon: "bg-[#12291f] text-[#4ec08a]", badge: "bg-[#12291f] text-[#4ec08a]" },
  violet: { icon: "bg-[#211d33] text-[#a390ea]", badge: "bg-[#211d33] text-[#a390ea]" },
  blue: { icon: "bg-[#16213c] text-[#7d9cf5]", badge: "bg-[#16213c] text-[#7d9cf5]" },
  red: { icon: "bg-[#2d1a1c] text-[#e0716c]", badge: "bg-[#2d1a1c] text-[#e0716c]" },
  teal: { icon: "bg-[#12282b] text-[#54bfc0]", badge: "bg-[#12282b] text-[#54bfc0]" },
  amber: { icon: "bg-[#2b2417] text-[#d9a441]", badge: "bg-[#2b2417] text-[#d9a441]" },
};

export function MetricCard({
  label,
  value,
  badge,
  caption,
  icon,
  tone,
}: {
  label: string;
  value: number;
  /** Small percentage/status pill. Omitted when there is nothing to compare against. */
  badge?: string | null;
  caption: string;
  icon: React.ReactNode;
  tone: MetricTone;
}) {
  const t = TONES[tone];
  return (
    <div className="rounded-xl border border-line bg-surface p-4 transition-colors hover:border-line-strong">
      <div className="flex items-center gap-2.5">
        <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-full", t.icon)}>
          {icon}
        </span>
        <p className="min-w-0 flex-1 truncate text-md font-medium text-ink-muted">{label}</p>
      </div>
      <div className="mt-3 flex items-center gap-2">
        <p className="tabular text-2xl font-semibold leading-none text-ink">{value.toLocaleString()}</p>
        <span className="flex-1" />
        {badge && (
          <span className={cn("tabular rounded-md px-1.5 py-0.5 text-xs font-semibold", t.badge)}>{badge}</span>
        )}
      </div>
      <p className="mt-2 truncate text-sm text-ink-subtle">{caption}</p>
    </div>
  );
}

export function MetricCardSkeleton() {
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <div className="flex items-center gap-2.5">
        <Skeleton className="h-9 w-9 rounded-full" />
        <Skeleton className="h-3 w-20" />
      </div>
      <Skeleton className="mt-3 h-7 w-14" />
      <Skeleton className="mt-2 h-3 w-24" />
    </div>
  );
}

export function MetricGrid({ children }: { children: React.ReactNode }) {
  return <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">{children}</div>;
}
