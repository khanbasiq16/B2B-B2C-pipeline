"use client";

import { RefreshCw } from "lucide-react";
import { DashboardShell, useShell } from "@/components/layout/DashboardShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { SmtpCard } from "@/components/smtp/SmtpCard";
import { Button } from "@/components/ui/Button";
import { useAuthGuard } from "@/lib/useAuthGuard";

export default function SmtpSettingsPage() {
  const ready = useAuthGuard();
  if (!ready) return null;

  return (
    <DashboardShell breadcrumbs={[{ label: "Settings", href: "/settings" }, { label: "Email / SMTP" }]}>
      <SmtpSettingsContent />
    </DashboardShell>
  );
}

function SmtpSettingsContent() {
  const { smtp, refreshSmtp } = useShell();

  return (
    <>
      <PageHeader
        title="Email / SMTP"
        subtitle="Outbound mail server used to deliver generated outreach emails."
        actions={
          <Button size="lg" className="h-10" onClick={() => refreshSmtp(true)}>
            <RefreshCw size={14} />
            Re-check SMTP
          </Button>
        }
      />
      <SmtpCard smtp={smtp} onRefresh={refreshSmtp} />
    </>
  );
}
