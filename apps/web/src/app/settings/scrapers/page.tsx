"use client";

import { DashboardShell } from "@/components/layout/DashboardShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { ScrapersCard } from "@/components/smtp/ScrapersCard";
import { useAuthGuard } from "@/lib/useAuthGuard";

export default function ScrapersPage() {
  const ready = useAuthGuard();
  if (!ready) return null;

  return (
    <DashboardShell breadcrumbs={[{ label: "Settings", href: "/settings" }, { label: "Scrapers" }]}>
      <PageHeader
        title="Scrapers"
        subtitle="Configure lead sources and Apify actors used when campaigns collect prospects."
      />
      <ScrapersCard />
    </DashboardShell>
  );
}
