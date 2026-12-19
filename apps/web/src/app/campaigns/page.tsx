"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { CampaignList } from "@/components/campaigns/CampaignList";
import { CampaignAnalyticsPanel } from "@/components/campaigns/CampaignAnalyticsPanel";
import { useCampaigns } from "@/components/campaigns/useCampaigns";
import { DashboardShell } from "@/components/layout/DashboardShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { useAuthGuard } from "@/lib/useAuthGuard";

export default function CampaignsPage() {
  const ready = useAuthGuard();
  if (!ready) return null;

  return (
    <DashboardShell breadcrumbs={[{ label: "Campaigns" }]}>
      <CampaignsContent />
    </DashboardShell>
  );
}

function CampaignsContent() {
  const { campaigns, activity, error, reload } = useCampaigns();
  const [newOpen, setNewOpen] = useState(false);

  return (
    <>
      <PageHeader
        title="Campaigns"
        subtitle="Create, monitor and manage your lead generation campaigns."
        actions={
          <Button variant="primary" size="lg" className="h-10" onClick={() => setNewOpen(true)}>
            <Plus size={15} />
            New Campaign
          </Button>
        }
      />

      <CampaignAnalyticsPanel campaigns={campaigns} />

      <CampaignList
        campaigns={campaigns}
        activity={activity}
        error={error}
        reload={reload}
        newOpen={newOpen}
        onNewOpenChange={setNewOpen}
      />
    </>
  );
}
