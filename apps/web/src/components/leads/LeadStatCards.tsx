import { CheckCircle2, Mail, Send, Users } from "lucide-react";
import { Skeleton } from "@/components/ui/Skeleton";
import { cn } from "@/lib/cn";
import type { LeadStats } from "@/types";

function pct(part: number, whole: number): string | null {
  if (!whole) return null;
  return `${Math.round((part / whole) * 100)}%`;
}

export function LeadStatCards({ stats }: { stats: LeadStats | null }) {
  if (!stats) {
    return (
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="rounded-xl border border-line bg-surface p-4">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="mt-3 h-7 w-12" />
            <Skeleton className="mt-2 h-3 w-24" />
          </div>
        ))}
      </div>
    );
  }

  const cards = [
    {
      label: "Total Leads",
      value: stats.totalLeads,
      caption: "All prospects",
      icon: <Users size={14} />,
      tint: "text-accent",
    },
    {
      label: "Qualified",
      value: stats.qualifiedLeads,
      caption: pct(stats.qualifiedLeads, stats.totalLeads)
        ? `${pct(stats.qualifiedLeads, stats.totalLeads)} of leads`
        : "No leads yet",
      icon: <CheckCircle2 size={14} />,
      tint: "text-success",
    },
    {
      label: "Emails Found",
      value: stats.emailsFound,
      caption: pct(stats.emailsFound, stats.totalLeads)
        ? `${pct(stats.emailsFound, stats.totalLeads)} coverage`
        : "No leads yet",
      icon: <Mail size={14} />,
      tint: "text-info",
    },
    {
      label: "Emails Sent",
      value: stats.emailsSent,
      caption: pct(stats.emailsSent, stats.emailsFound)
        ? `${pct(stats.emailsSent, stats.emailsFound)} delivered`
        : "None sent yet",
      icon: <Send size={14} />,
      tint: "text-warning",
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {cards.map((card) => (
        <div
          key={card.label}
          className="rounded-xl border border-line bg-surface p-4 transition-colors hover:border-line-strong"
        >
          <div className="flex items-center gap-2">
            <span className={cn("shrink-0", card.tint)}>{card.icon}</span>
            <p className="truncate text-sm font-medium text-ink-muted">{card.label}</p>
          </div>
          <p className="tabular mt-2 text-2xl font-semibold leading-none text-ink">{card.value}</p>
          <p className="mt-1.5 truncate text-sm text-ink-subtle">{card.caption}</p>
        </div>
      ))}
    </div>
  );
}
