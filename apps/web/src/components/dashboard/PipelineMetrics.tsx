import { AlertTriangle, CheckCircle2, MailCheck, MessageSquare, Send, UserMinus } from "lucide-react";
import { percentOf } from "@/lib/format";
import { MetricCard, MetricCardSkeleton, MetricGrid, type MetricTone } from "./MetricCard";
import type { LeadStats } from "@/types";

/**
 * The six pipeline metrics. Each percentage is relative to the stage it flows
 * from, so the number always answers "of the leads that got this far, how many
 * made it?" — never a made-up denominator.
 */
export function PipelineMetrics({ stats }: { stats: LeadStats | null }) {
  if (!stats) {
    return (
      <MetricGrid>
        {Array.from({ length: 6 }).map((_, i) => (
          <MetricCardSkeleton key={i} />
        ))}
      </MetricGrid>
    );
  }

  const attempted = stats.emailsSent + stats.failed;

  const cards: {
    label: string;
    value: number;
    pct: number | null;
    caption: string;
    icon: React.ReactNode;
    tone: MetricTone;
  }[] = [
    {
      label: "Qualified",
      value: stats.qualifiedLeads,
      pct: percentOf(stats.qualifiedLeads, stats.totalLeads),
      caption: "Leads qualified",
      icon: <CheckCircle2 size={16} />,
      tone: "emerald",
    },
    {
      label: "Email Ready",
      value: stats.emailReady,
      pct: percentOf(stats.emailReady, stats.qualifiedLeads),
      caption: "Ready to send",
      icon: <MailCheck size={16} />,
      tone: "violet",
    },
    {
      label: "Sent",
      value: stats.emailsSent,
      pct: percentOf(stats.emailsSent, attempted),
      caption: "Emails sent",
      icon: <Send size={16} />,
      tone: "blue",
    },
    {
      label: "Failed",
      value: stats.failed,
      pct: percentOf(stats.failed, attempted),
      caption: "Delivery failed",
      icon: <AlertTriangle size={16} />,
      tone: "red",
    },
    {
      label: "Replies",
      value: stats.replies,
      pct: percentOf(stats.replies, stats.emailsSent),
      caption: "Total replies",
      icon: <MessageSquare size={16} />,
      tone: "teal",
    },
    {
      label: "Unsubscribed",
      value: stats.unsubscribed,
      pct: percentOf(stats.unsubscribed, stats.emailsSent),
      caption: "Unsubscribed",
      icon: <UserMinus size={16} />,
      tone: "amber",
    },
  ];

  return (
    <MetricGrid>
      {cards.map((card) => (
        <MetricCard
          key={card.label}
          label={card.label}
          value={card.value}
          badge={card.pct === null ? null : `${card.pct}%`}
          caption={card.caption}
          icon={card.icon}
          tone={card.tone}
        />
      ))}
    </MetricGrid>
  );
}
