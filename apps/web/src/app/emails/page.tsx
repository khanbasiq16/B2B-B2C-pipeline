"use client";

import { DashboardShell } from "@/components/layout/DashboardShell";
import { LeadsWorkspace } from "@/components/leads/LeadsWorkspace";
import { useAuthGuard } from "@/lib/useAuthGuard";

export default function EmailActivityPage() {
  const ready = useAuthGuard();
  if (!ready) return null;

  return (
    <DashboardShell breadcrumbs={[{ label: "Email Activity" }]}>
      <LeadsWorkspace
        mode="emails"
        title="Email Activity"
        subtitle="Every email generated or sent, and exactly what happened to it."
      />
    </DashboardShell>
  );
}
