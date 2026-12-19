"use client";

import { DiscoveryForm } from "@/components/leadDatabase/DiscoveryForm";
import { DashboardShell } from "@/components/layout/DashboardShell";
import { useAuthGuard } from "@/lib/useAuthGuard";

export default function CustomCrawlerPage() {
  const ready = useAuthGuard();
  if (!ready) return null;
  return (
    <DashboardShell breadcrumbs={[{ label: "Lead Discovery", href: "/discovery" }, { label: "Custom Crawler" }]}>
      <DiscoveryForm custom />
    </DashboardShell>
  );
}
