"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Plus } from "lucide-react";
import { CampaignList } from "@/components/campaigns/CampaignList";
import { useCampaigns } from "@/components/campaigns/useCampaigns";
import { PipelineMetrics } from "@/components/dashboard/PipelineMetrics";
import { DashboardShell, useShell } from "@/components/layout/DashboardShell";
import { PageHeader, SectionHeader } from "@/components/layout/PageHeader";
import { SmtpCard } from "@/components/smtp/SmtpCard";
import { Button } from "@/components/ui/Button";
import { apiFetch } from "@/lib/api";
import { firstNameOf, greeting } from "@/lib/format";
import { useAuthGuard } from "@/lib/useAuthGuard";
import type { LeadStats } from "@/types";

const STATS_POLL_MS = 5000;

export default function DashboardPage() {
  const ready = useAuthGuard();
  if (!ready) return null;

  return (
    <DashboardShell breadcrumbs={[{ label: "Dashboard" }]}>
      <DashboardContent />
    </DashboardShell>
  );
}

function DashboardContent() {
  const { smtp, session, refreshSmtp } = useShell();
  const { campaigns, activity, error, reload } = useCampaigns();
  const [stats, setStats] = useState<LeadStats | null>(null);
  const [newOpen, setNewOpen] = useState(false);

  useEffect(() => {
    const load = () =>
      apiFetch<{ stats: LeadStats }>("/api/stats/overview")
        .then((data) => setStats(data.stats))
        .catch(() => {});
    load();
    const id = setInterval(load, STATS_POLL_MS);
    return () => clearInterval(id);
  }, []);

  const name = session ? firstNameOf(session.displayName || session.user) : "";

  return (
    <>
      <PageHeader
        title={
          <span>
            {greeting()}
            {name && `, ${name}`}! <span aria-hidden>👋</span>
          </span>
        }
        subtitle="Here's what's happening with your lead generation pipeline."
        actions={
          <Button variant="primary" size="lg" className="h-10" onClick={() => setNewOpen(true)}>
            <Plus size={15} />
            New Campaign
          </Button>
        }
      />

      <div className="space-y-6">
        <PipelineMetrics stats={stats} />

        <SmtpCard
          smtp={smtp}
          onRefresh={refreshSmtp}
          onManage={() => (window.location.href = "/settings")}
        />

        <section>
          <SectionHeader
            title="Campaigns"
            actions={
              <>
                <Link
                  href="/campaigns"
                  className="inline-flex items-center gap-1 text-md font-medium text-accent transition-colors hover:text-accent-hover"
                >
                  View all
                  <ArrowRight size={13} />
                </Link>
                <Button size="lg" className="h-10" onClick={() => setNewOpen(true)}>
                  <Plus size={14} />
                  New Campaign
                </Button>
              </>
            }
          />
          <CampaignList
            campaigns={campaigns}
            activity={activity}
            error={error}
            reload={reload}
            newOpen={newOpen}
            onNewOpenChange={setNewOpen}
            limit={3}
          />
        </section>
      </div>
    </>
  );
}
