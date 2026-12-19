"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Field, Input, Select } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { ErrorState } from "@/components/ui/EmptyState";
import { apiFetch, ApiError } from "@/lib/api";
import type { Campaign, Lead } from "@/types";

export function AddLeadModal({
  open,
  onOpenChange,
  campaignId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Fixed when opened from a campaign; otherwise the user picks one. */
  campaignId?: string;
  onCreated: (lead: Lead) => void;
}) {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [form, setForm] = useState({
    campaignId: campaignId ?? "",
    companyName: "",
    website: "",
    email: "",
    phone: "",
    city: "",
    state: "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setForm({
      campaignId: campaignId ?? "",
      companyName: "",
      website: "",
      email: "",
      phone: "",
      city: "",
      state: "",
    });
    if (campaignId) return;
    apiFetch<{ campaigns: Campaign[] }>("/api/campaigns")
      .then((data) => setCampaigns(data.campaigns))
      .catch(() => setError("Could not load campaigns"));
  }, [open, campaignId]);

  function set<K extends keyof typeof form>(key: K, value: string) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.campaignId) {
      setError("Choose a campaign for this lead");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const data = await apiFetch<{ lead: Lead }>(`/api/campaigns/${form.campaignId}/leads`, {
        method: "POST",
        body: JSON.stringify({
          companyName: form.companyName,
          website: form.website,
          email: form.email || undefined,
          phone: form.phone || undefined,
          city: form.city || undefined,
          state: form.state || undefined,
        }),
      });
      onCreated(data.lead);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to add lead");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Add Lead"
      description="Manually add a prospect. It runs through the same validation as scraped leads."
      footer={
        <>
          <span className="flex-1" />
          <Button onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" form="add-lead-form" type="submit" disabled={saving}>
            {saving ? (
              <>
                <Loader2 size={12} className="animate-spin" />
                Adding…
              </>
            ) : (
              "Add Lead"
            )}
          </Button>
        </>
      }
    >
      <form id="add-lead-form" onSubmit={submit} className="space-y-4">
        {error && <ErrorState message={error} />}

        {!campaignId && (
          <Field label="Campaign" htmlFor="lead-campaign">
            <Select
              id="lead-campaign"
              value={form.campaignId}
              onChange={(e) => set("campaignId", e.target.value)}
              required
            >
              <option value="">Select a campaign…</option>
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
        )}

        <Field label="Company name" htmlFor="lead-company">
          <Input
            id="lead-company"
            value={form.companyName}
            onChange={(e) => set("companyName", e.target.value)}
            placeholder="Ronnie Roofer"
            required
          />
        </Field>

        <Field
          label="Website"
          htmlFor="lead-website"
          hint="Required — the pipeline qualifies leads by analyzing their site."
        >
          <Input
            id="lead-website"
            value={form.website}
            onChange={(e) => set("website", e.target.value)}
            placeholder="ronnieroofer.com"
            required
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Email" htmlFor="lead-email" hint="Optional">
            <Input
              id="lead-email"
              type="email"
              value={form.email}
              onChange={(e) => set("email", e.target.value)}
              placeholder="info@ronnieroofer.com"
            />
          </Field>
          <Field label="Phone" htmlFor="lead-phone" hint="Optional">
            <Input
              id="lead-phone"
              value={form.phone}
              onChange={(e) => set("phone", e.target.value)}
              placeholder="(281) 555-0130"
            />
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="City" htmlFor="lead-city" hint="Optional">
            <Input id="lead-city" value={form.city} onChange={(e) => set("city", e.target.value)} placeholder="Houston" />
          </Field>
          <Field label="State" htmlFor="lead-state" hint="Optional">
            <Input id="lead-state" value={form.state} onChange={(e) => set("state", e.target.value)} placeholder="TX" />
          </Field>
        </div>
      </form>
    </Modal>
  );
}
