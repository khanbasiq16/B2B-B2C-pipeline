"use client";

import { DashboardShell } from "@/components/layout/DashboardShell";
import { LeadsWorkspace } from "@/components/leads/LeadsWorkspace";
import { useAuthGuard } from "@/lib/useAuthGuard";

export default function LeadsPage() {
  const ready = useAuthGuard();
  if (!ready) return null;

  return (
    <DashboardShell breadcrumbs={[{ label: "Leads" }]}>
      <LeadsWorkspace />
    </DashboardShell>
  );
}
