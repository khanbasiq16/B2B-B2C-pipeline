"use client";

import { DiscoveryForm } from "@/components/leadDatabase/DiscoveryForm";
import { DashboardShell } from "@/components/layout/DashboardShell";
import { useAuthGuard } from "@/lib/useAuthGuard";

export default function NewDiscoveryPage() {
  const ready = useAuthGuard();
  if (!ready) return null;
  return (
    <DashboardShell breadcrumbs={[{ label: "Lead Discovery", href: "/discovery" }, { label: "New Discovery" }]}>
      <DiscoveryForm />
    </DashboardShell>
  );
}
