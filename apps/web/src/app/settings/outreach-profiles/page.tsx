"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, Plus, Save, Sparkles, Star, Trash2 } from "lucide-react";
import { DashboardShell } from "@/components/layout/DashboardShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/Card";
import { ErrorState } from "@/components/ui/EmptyState";
import { Field, Input, Select, Textarea } from "@/components/ui/Field";
import { ConfirmDialog } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import { useAuthGuard } from "@/lib/useAuthGuard";
import type { OutreachProfile } from "@/types";

type Draft = {
  label: string;
  fullName: string;
  jobTitle: string;
  companyName: string;
  companyWebsiteUrl: string;
  senderEmail: string;
  whatWeDo: string;
  servicesOffered: string;
  idealCustomer: string;
  targetIndustries: string;
  valueProposition: string;
  preferredTone: "professional" | "friendly" | "consultative" | "direct";
  messageLength: "short" | "medium" | "long";
  defaultCta: string;
  signature: string;
  whatsappIntro: string;
  physicalAddress: string;
  isDefault: boolean;
};

const EMPTY: Draft = {
  label: "",
  fullName: "",
  jobTitle: "",
  companyName: "",
  companyWebsiteUrl: "",
  senderEmail: "",
  whatWeDo: "",
  servicesOffered: "",
  idealCustomer: "",
  targetIndustries: "",
  valueProposition: "",
  preferredTone: "professional",
  messageLength: "short",
  defaultCta: "",
  signature: "",
  whatsappIntro: "",
  physicalAddress: "",
  isDefault: false,
};

const toDraft = (p: OutreachProfile): Draft => ({
  label: p.label ?? "",
  fullName: p.fullName ?? "",
  jobTitle: p.jobTitle ?? "",
  companyName: p.companyName ?? "",
  companyWebsiteUrl: p.companyWebsiteUrl ?? "",
  senderEmail: p.senderEmail ?? "",
  whatWeDo: p.whatWeDo ?? "",
  servicesOffered: p.servicesOffered ?? "",
  idealCustomer: p.idealCustomer ?? "",
  targetIndustries: (p.targetIndustries ?? []).join(", "),
  valueProposition: p.valueProposition ?? "",
  preferredTone: p.preferredTone ?? "professional",
  messageLength: p.messageLength ?? "short",
  defaultCta: p.defaultCta ?? "",
  signature: p.signature ?? "",
  whatsappIntro: p.whatsappIntro ?? "",
  physicalAddress: p.physicalAddress ?? "",
  isDefault: Boolean(p.isDefault),
});

export default function OutreachProfilesPage() {
  const ready = useAuthGuard();
  if (!ready) return null;
  return (
    <DashboardShell breadcrumbs={[{ label: "Settings", href: "/settings" }, { label: "AI Outreach Profiles" }]}>
      <Content />
    </DashboardShell>
  );
}

function Content() {
  const toast = useToast();
  const [profiles, setProfiles] = useState<OutreachProfile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | "new" | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [generatingOffer, setGeneratingOffer] = useState(false);
  const [deleting, setDeleting] = useState<OutreachProfile | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await apiFetch<{ profiles: OutreachProfile[] }>("/api/outreach-profile/profiles");
      setProfiles(r.profiles);
      setError(null);
      return r.profiles;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load profiles");
      return [];
    }
  }, []);

  useEffect(() => {
    load().then((ps) => {
      if (ps[0]) {
        setSelected(ps[0].id);
        setDraft(toDraft(ps[0]));
      } else {
        setSelected("new");
      }
    });
  }, [load]);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const current = profiles?.find((p) => p.id === selected);

  async function generateOffer() {
    if (!draft.jobTitle.trim() && !draft.companyName.trim() && !draft.companyWebsiteUrl.trim() && !draft.whatWeDo.trim() && !draft.servicesOffered.trim() && !draft.valueProposition.trim()) {
      toast("Enter your job title, company name, or website first", "error");
      return;
    }
    setGeneratingOffer(true);
    try {
      const r = await apiFetch<{ whatWeDo: string; servicesOffered: string; valueProposition: string }>("/api/outreach-profile/generate-offer", {
        method: "POST",
        body: JSON.stringify({
          fullName: draft.fullName,
          jobTitle: draft.jobTitle,
          companyName: draft.companyName,
          companyWebsiteUrl: draft.companyWebsiteUrl,
          idealCustomer: draft.idealCustomer,
          targetIndustries: draft.targetIndustries,
          preferredTone: draft.preferredTone,
          whatWeDo: draft.whatWeDo,
          servicesOffered: draft.servicesOffered,
          valueProposition: draft.valueProposition,
        }),
      });
      setDraft((d) => ({
        ...d,
        whatWeDo: r.whatWeDo,
        servicesOffered: r.servicesOffered,
        valueProposition: r.valueProposition,
      }));
      toast("Offer details generated — review before saving");
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to generate offer details", "error");
    } finally {
      setGeneratingOffer(false);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const body = { ...draft, targetIndustries: draft.targetIndustries.split(",").map((s) => s.trim()).filter(Boolean) };
      const r = await apiFetch<{ profile: OutreachProfile }>(selected && selected !== "new" ? `/api/outreach-profile/profiles/${selected}` : "/api/outreach-profile/profiles", {
        method: selected && selected !== "new" ? "PUT" : "POST",
        body: JSON.stringify(body),
      });
      toast(r.profile.missingForPitch?.length ? `Saved — still missing: ${r.profile.missingForPitch.join(", ")}` : "Profile saved");
      await load();
      setSelected(r.profile.id);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to save", "error");
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!deleting) return;
    try {
      await apiFetch(`/api/outreach-profile/profiles/${deleting.id}`, { method: "DELETE" });
      toast("Profile deleted");
      const ps = await load();
      setSelected(ps[0]?.id ?? "new");
      setDraft(ps[0] ? toDraft(ps[0]) : EMPTY);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to delete", "error");
    } finally {
      setDeleting(null);
    }
  }

  return (
    <>
      <PageHeader
        title="AI Outreach Profiles"
        subtitle="What you sell and how you sound. The AI writes each email or WhatsApp pitch from one of these profiles plus the lead's own website — it never invents facts you didn't give it."
      />
      {error && <ErrorState message={error} onRetry={load} className="mb-4" />}
      <div className="grid gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
        <Card className="self-start">
          <CardHeader>
            <CardTitle>Profiles</CardTitle>
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto"
              onClick={() => {
                setSelected("new");
                setDraft(EMPTY);
              }}
            >
              <Plus size={12} /> New
            </Button>
          </CardHeader>
          {!profiles ? (
            <CardBody>
              <Skeleton className="h-16" />
            </CardBody>
          ) : profiles.length === 0 ? (
            <CardBody className="text-md text-ink-subtle">No profiles yet.</CardBody>
          ) : (
            <ul className="divide-y divide-line">
              {profiles.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setSelected(p.id);
                      setDraft(toDraft(p));
                    }}
                    className={`w-full px-5 py-3 text-left transition-colors hover:bg-surface-hover ${selected === p.id ? "bg-surface-hover" : ""}`}
                  >
                    <span className="flex items-center gap-2 text-md font-medium text-ink">
                      {p.label || p.companyName || p.fullName}
                      {p.isDefault && <Star size={12} className="text-warning" />}
                    </span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-sm text-ink-subtle">
                      {p.missingForPitch?.length ? (
                        <>
                          <AlertTriangle size={11} className="text-warning" /> incomplete
                        </>
                      ) : (
                        <>
                          <CheckCircle2 size={11} className="text-success" /> ready for AI
                        </>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {selected && (
          <form onSubmit={save} className="space-y-5">
            {current?.missingForPitch && current.missingForPitch.length > 0 && (
              <Card className="border-warning-border">
                <CardBody className="text-md text-ink-muted">
                  The AI won&apos;t generate messages from this profile until you fill in: <strong className="text-ink">{current.missingForPitch.join(", ")}</strong>.
                </CardBody>
              </Card>
            )}
            <Card>
              <CardHeader>
                <CardTitle>Who you are</CardTitle>
              </CardHeader>
              <CardBody className="grid gap-4 sm:grid-cols-2">
                <Field label="Profile name" htmlFor="p-label" hint="e.g. Packaging — US manufacturers">
                  <Input id="p-label" value={draft.label} onChange={(e) => set("label", e.target.value)} required />
                </Field>
                <Field label="Your name" htmlFor="p-name">
                  <Input id="p-name" value={draft.fullName} onChange={(e) => set("fullName", e.target.value)} required />
                </Field>
                <Field label="Job title" htmlFor="p-title">
                  <Input id="p-title" value={draft.jobTitle} onChange={(e) => set("jobTitle", e.target.value)} />
                </Field>
                <Field label="Company name *" htmlFor="p-company">
                  <Input id="p-company" value={draft.companyName} onChange={(e) => set("companyName", e.target.value)} />
                </Field>
                <Field label="Company website" htmlFor="p-site">
                  <Input id="p-site" value={draft.companyWebsiteUrl} onChange={(e) => set("companyWebsiteUrl", e.target.value)} placeholder="https://" />
                </Field>
                <Field label="Sender email" htmlFor="p-email">
                  <Input id="p-email" type="email" value={draft.senderEmail} onChange={(e) => set("senderEmail", e.target.value)} />
                </Field>
              </CardBody>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>What you offer</CardTitle>
                <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={generateOffer} disabled={generatingOffer}>
                  {generatingOffer ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                  {generatingOffer ? "Generating…" : "Generate with AI"}
                </Button>
              </CardHeader>
              <CardBody className="grid gap-4">
                <Field label="What your company does *" htmlFor="p-what">
                  <Textarea id="p-what" rows={2} value={draft.whatWeDo} onChange={(e) => set("whatWeDo", e.target.value)} />
                </Field>
                <Field label="Products / services *" htmlFor="p-services">
                  <Textarea id="p-services" rows={2} value={draft.servicesOffered} onChange={(e) => set("servicesOffered", e.target.value)} />
                </Field>
                <Field label="Value proposition *" htmlFor="p-value" hint="Why a buyer should care — only claims you can back up">
                  <Textarea id="p-value" rows={2} value={draft.valueProposition} onChange={(e) => set("valueProposition", e.target.value)} />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Ideal customer" htmlFor="p-icp">
                    <Textarea id="p-icp" rows={2} value={draft.idealCustomer} onChange={(e) => set("idealCustomer", e.target.value)} />
                  </Field>
                  <Field label="Target industries" htmlFor="p-ind" hint="Comma separated">
                    <Textarea id="p-ind" rows={2} value={draft.targetIndustries} onChange={(e) => set("targetIndustries", e.target.value)} />
                  </Field>
                </div>
              </CardBody>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>How you write</CardTitle>
              </CardHeader>
              <CardBody className="grid gap-4 sm:grid-cols-2">
                <Field label="Tone" htmlFor="p-tone">
                  <Select id="p-tone" value={draft.preferredTone} onChange={(e) => set("preferredTone", e.target.value as Draft["preferredTone"])}>
                    <option value="professional">Professional</option>
                    <option value="friendly">Friendly</option>
                    <option value="consultative">Consultative</option>
                    <option value="direct">Direct</option>
                  </Select>
                </Field>
                <Field label="Message length" htmlFor="p-len">
                  <Select id="p-len" value={draft.messageLength} onChange={(e) => set("messageLength", e.target.value as Draft["messageLength"])}>
                    <option value="short">Short</option>
                    <option value="medium">Medium</option>
                    <option value="long">Long</option>
                  </Select>
                </Field>
                <Field label="Call to action" htmlFor="p-cta" className="sm:col-span-2" hint="e.g. Would a free sample pack be useful?">
                  <Input id="p-cta" value={draft.defaultCta} onChange={(e) => set("defaultCta", e.target.value)} />
                </Field>
                <Field label="WhatsApp introduction" htmlFor="p-wa" className="sm:col-span-2" hint="How to introduce yourself in the first WhatsApp line">
                  <Input id="p-wa" value={draft.whatsappIntro} onChange={(e) => set("whatsappIntro", e.target.value)} placeholder="Hi, this is Sara from Northwind Packaging" />
                </Field>
                <Field label="Email signature" htmlFor="p-sig" className="sm:col-span-2">
                  <Textarea id="p-sig" rows={3} value={draft.signature} onChange={(e) => set("signature", e.target.value)} />
                </Field>
                <Field label="Physical address (email footer)" htmlFor="p-addr" className="sm:col-span-2">
                  <Input id="p-addr" value={draft.physicalAddress} onChange={(e) => set("physicalAddress", e.target.value)} />
                </Field>
                <label className="flex items-center gap-2 text-md text-ink sm:col-span-2">
                  <input type="checkbox" checked={draft.isDefault} onChange={(e) => set("isDefault", e.target.checked)} />
                  Default profile <Badge tone="neutral">used when a campaign doesn&apos;t pick one</Badge>
                </label>
              </CardBody>
            </Card>
            <div className="flex gap-2">
              <Button type="submit" variant="primary" size="lg" disabled={saving || !draft.label.trim() || !draft.fullName.trim()}>
                {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Save profile
              </Button>
              {current && (
                <Button type="button" variant="danger-ghost" size="lg" onClick={() => setDeleting(current)}>
                  <Trash2 size={14} /> Delete
                </Button>
              )}
            </div>
          </form>
        )}
      </div>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Delete profile"
        message={`Delete "${deleting?.label || deleting?.companyName}"? Campaigns that use it must be switched first.`}
        confirmLabel="Delete"
        destructive
        onConfirm={remove}
      />
    </>
  );
}
