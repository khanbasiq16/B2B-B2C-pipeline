"use client";

import { useEffect, useMemo, useState } from "react";
import { Info, Loader2, LogOut, Save, ShieldCheck, Sparkles } from "lucide-react";
import { DashboardShell, useShell } from "@/components/layout/DashboardShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { ScrapersCard } from "@/components/smtp/ScrapersCard";
import { Button } from "@/components/ui/Button";
import { ErrorState } from "@/components/ui/EmptyState";
import { Field, Input, Textarea } from "@/components/ui/Field";
import { PhoneField } from "@/components/ui/PhoneField";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { apiFetch, ApiError } from "@/lib/api";
import { initialsOf } from "@/lib/format";
import { useAuthGuard } from "@/lib/useAuthGuard";
import type { OutreachProfile } from "@/types";
import { SendingModeCard } from "@/components/settings/SendingModeCard";

export default function SettingsPage() {
  const ready = useAuthGuard();
  if (!ready) return null;

  return (
    <DashboardShell breadcrumbs={[{ label: "Settings" }]}>
      <SettingsContent />
    </DashboardShell>
  );
}

function SettingsContent() {
  const { session } = useShell();

  async function logout() {
    await apiFetch("/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  return (
    <>
      <PageHeader
        title="Settings"
        subtitle="Account and server configuration."
      />

      <div className="space-y-6">
        <SendingModeCard />

        <section className="rounded-xl border border-line bg-surface">
          <div className="px-5 py-4">
            <h2 className="text-lg font-semibold tracking-tight text-ink">Account</h2>
          </div>
          <div className="border-t border-line p-5">
            <div className="flex items-center gap-3.5">
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-accent-soft text-md font-semibold text-accent">
                {session ? initialsOf(session.displayName || session.user) : "…"}
              </span>
              <div className="min-w-0 flex-1">
                {session ? (
                  <>
                    <p className="truncate text-md font-medium text-ink">{session.displayName}</p>
                    <p className="truncate text-sm text-ink-muted">
                      {session.user} · {session.role}
                    </p>
                  </>
                ) : (
                  <div className="space-y-1.5">
                    <Skeleton className="h-3.5 w-32" />
                    <Skeleton className="h-3 w-24" />
                  </div>
                )}
              </div>
              <Button variant="danger-ghost" size="lg" className="h-10" onClick={logout}>
                <LogOut size={14} />
                Log out
              </Button>
            </div>

            <div className="mt-5 flex gap-2.5 rounded-lg border border-line bg-surface-raised px-4 py-3">
              <ShieldCheck size={15} className="mt-0.5 shrink-0 text-ink-subtle" />
              <p className="text-sm leading-relaxed text-ink-muted">
                This dashboard uses a single shared admin credential. Sign-in details and SMTP
                credentials are configured through server environment variables and are never sent to
                the browser.
              </p>
            </div>
          </div>
        </section>

        <OutreachProfileCard />

        <section className="rounded-xl border border-line bg-surface">
          <div className="px-5 py-4">
            <h2 className="text-lg font-semibold tracking-tight text-ink">Pipeline Configuration</h2>
          </div>
          <div className="border-t border-line p-5">
            <div className="flex gap-2.5 rounded-lg border border-line bg-surface-raised px-4 py-3">
              <Info size={15} className="mt-0.5 shrink-0 text-ink-subtle" />
              <div className="text-sm leading-relaxed text-ink-muted">
                <p>
                  AI provider, model and API key are managed in{" "}
                  <a href="/settings/ai" className="text-accent hover:text-accent-hover">
                    Settings → AI Models
                  </a>{" "}
                  and stored encrypted in the database. Scraping and sending limits are still set on
                  the server through environment variables.
                </p>
                <p className="mt-2">
                  The relevant keys are{" "}
                  <code className="rounded bg-surface-hover px-1 py-0.5 font-mono text-xs text-ink">
                    APIFY_API_TOKEN
                  </code>
                  ,{" "}
                  <code className="rounded bg-surface-hover px-1 py-0.5 font-mono text-xs text-ink">
                    AI_CONFIG_ENCRYPTION_KEY
                  </code>
                  ,{" "}
                  <code className="rounded bg-surface-hover px-1 py-0.5 font-mono text-xs text-ink">
                    SMTP_*
                  </code>{" "}
                  and{" "}
                  <code className="rounded bg-surface-hover px-1 py-0.5 font-mono text-xs text-ink">
                    MAX_EMAILS_PER_DAY
                  </code>
                  . Restart the API and worker after changing them.
                </p>
              </div>
            </div>
          </div>
        </section>
        <ScrapersCard />
      </div>
    </>
  );
}

const PROFILE_FIELDS = [
  "fullName",
  "jobTitle",
  "companyName",
  "senderEmail",
  "replyToEmail",
  "phone",
  "portfolioUrl",
  "companyWebsiteUrl",
  "githubUrl",
  "linkedinUrl",
  "behanceUrl",
  "dribbbleUrl",
  "bookingUrl",
  "location",
  "bio",
  "defaultCta",
  "signature",
  "physicalAddress",
] as const satisfies readonly (keyof OutreachProfile)[];

type ProfileForm = Record<(typeof PROFILE_FIELDS)[number], string>;

function emptyProfileForm(): ProfileForm {
  return Object.fromEntries(PROFILE_FIELDS.map((key) => [key, ""])) as ProfileForm;
}

function formFromProfile(profile: OutreachProfile): ProfileForm {
  const form = emptyProfileForm();
  for (const key of PROFILE_FIELDS) {
    form[key] = String(profile[key] ?? "");
  }
  return form;
}

function signaturePreview(form: ProfileForm) {
  if (form.signature.trim()) return form.signature.trim();
  return [
    "Best,",
    form.fullName,
    [form.jobTitle, form.companyName].filter(Boolean).join(" | "),
    form.senderEmail && `Email: ${form.senderEmail}`,
    form.phone && `Phone: ${form.phone}`,
    form.portfolioUrl && `Portfolio: ${form.portfolioUrl}`,
    form.companyWebsiteUrl && `Website: ${form.companyWebsiteUrl}`,
    form.linkedinUrl && `LinkedIn: ${form.linkedinUrl}`,
    form.githubUrl && `GitHub: ${form.githubUrl}`,
    form.behanceUrl && `Behance: ${form.behanceUrl}`,
    form.dribbbleUrl && `Dribbble: ${form.dribbbleUrl}`,
    form.bookingUrl && `Book a time: ${form.bookingUrl}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function OutreachProfileCard() {
  const toast = useToast();
  const [form, setForm] = useState<ProfileForm>(emptyProfileForm);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [generatingBio, setGeneratingBio] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch<{ profile: OutreachProfile }>("/api/outreach-profile")
      .then((data) => {
        if (!cancelled) setForm(formFromProfile(data.profile));
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Failed to load outreach profile");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const preview = useMemo(() => signaturePreview(form), [form]);

  function set(key: keyof ProfileForm, value: string) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const payload = Object.fromEntries(
        PROFILE_FIELDS.map((key) => [key, form[key].trim() || undefined])
      );
      const data = await apiFetch<{ profile: OutreachProfile }>("/api/outreach-profile", {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      setForm(formFromProfile(data.profile));
      toast("Outreach profile saved", "success");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to save outreach profile");
    } finally {
      setSaving(false);
    }
  }

  async function generateBio() {
    if (!form.fullName.trim()) {
      toast("Add a full name first so the AI has something to write from", "error");
      return;
    }
    setGeneratingBio(true);
    try {
      const data = await apiFetch<{ bio: string }>("/api/outreach-profile/generate-bio", {
        method: "POST",
        body: JSON.stringify({
          fullName: form.fullName,
          jobTitle: form.jobTitle,
          companyName: form.companyName,
          location: form.location,
          portfolioUrl: form.portfolioUrl,
          companyWebsiteUrl: form.companyWebsiteUrl,
          linkedinUrl: form.linkedinUrl,
          githubUrl: form.githubUrl,
          behanceUrl: form.behanceUrl,
          dribbbleUrl: form.dribbbleUrl,
        }),
      });
      set("bio", data.bio);
      toast("Bio generated", "success");
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Failed to generate bio", "error");
    } finally {
      setGeneratingBio(false);
    }
  }

  return (
    <section className="rounded-xl border border-line bg-surface">
      <div className="px-5 py-4">
        <h2 className="text-lg font-semibold tracking-tight text-ink">Outreach Profile</h2>
      </div>
      <div className="border-t border-line p-5">
        {error && <ErrorState message={error} className="mb-4" />}
        {loading ? (
          <div className="grid gap-3 sm:grid-cols-2">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-10 rounded-md" />
            ))}
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-5">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Full name" htmlFor="profile-full-name">
                <Input id="profile-full-name" value={form.fullName} onChange={(e) => set("fullName", e.target.value)} required />
              </Field>
              <Field label="Job title" htmlFor="profile-job-title">
                <Input id="profile-job-title" value={form.jobTitle} onChange={(e) => set("jobTitle", e.target.value)} />
              </Field>
              <Field label="Company / agency" htmlFor="profile-company">
                <Input id="profile-company" value={form.companyName} onChange={(e) => set("companyName", e.target.value)} />
              </Field>
              <Field label="Phone" htmlFor="profile-phone">
                <PhoneField id="profile-phone" value={form.phone} onChange={(val) => set("phone", val)} />
              </Field>
              <Field label="Sender email" htmlFor="profile-sender-email">
                <Input id="profile-sender-email" type="email" value={form.senderEmail} onChange={(e) => set("senderEmail", e.target.value)} />
              </Field>
              <Field label="Reply-to email" htmlFor="profile-reply-email">
                <Input id="profile-reply-email" type="email" value={form.replyToEmail} onChange={(e) => set("replyToEmail", e.target.value)} />
              </Field>
              <Field label="Portfolio website" htmlFor="profile-portfolio">
                <Input id="profile-portfolio" value={form.portfolioUrl} onChange={(e) => set("portfolioUrl", e.target.value)} placeholder="https://..." />
              </Field>
              <Field label="Company website" htmlFor="profile-website">
                <Input id="profile-website" value={form.companyWebsiteUrl} onChange={(e) => set("companyWebsiteUrl", e.target.value)} placeholder="https://..." />
              </Field>
              <Field label="LinkedIn URL" htmlFor="profile-linkedin">
                <Input id="profile-linkedin" value={form.linkedinUrl} onChange={(e) => set("linkedinUrl", e.target.value)} placeholder="https://..." />
              </Field>
              <Field label="GitHub URL" htmlFor="profile-github">
                <Input id="profile-github" value={form.githubUrl} onChange={(e) => set("githubUrl", e.target.value)} placeholder="https://..." />
              </Field>
              <Field label="Behance URL" htmlFor="profile-behance">
                <Input id="profile-behance" value={form.behanceUrl} onChange={(e) => set("behanceUrl", e.target.value)} placeholder="https://..." />
              </Field>
              <Field label="Dribbble URL" htmlFor="profile-dribbble">
                <Input id="profile-dribbble" value={form.dribbbleUrl} onChange={(e) => set("dribbbleUrl", e.target.value)} placeholder="https://..." />
              </Field>
              <Field label="Booking URL" htmlFor="profile-booking">
                <Input id="profile-booking" value={form.bookingUrl} onChange={(e) => set("bookingUrl", e.target.value)} placeholder="https://..." />
              </Field>
              <Field label="Location / service area" htmlFor="profile-location">
                <Input id="profile-location" value={form.location} onChange={(e) => set("location", e.target.value)} />
              </Field>
              <Field label="Default CTA" htmlFor="profile-cta" className="sm:col-span-2">
                <Input id="profile-cta" value={form.defaultCta} onChange={(e) => set("defaultCta", e.target.value)} />
              </Field>
              <Field
                label="Short professional bio"
                htmlFor="profile-bio"
                className="sm:col-span-2"
                action={
                  <Button type="button" variant="ghost" size="sm" onClick={generateBio} disabled={generatingBio}>
                    {generatingBio ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                    {generatingBio ? "Writing…" : "Write with AI"}
                  </Button>
                }
              >
                <Textarea id="profile-bio" className="min-h-20" value={form.bio} onChange={(e) => set("bio", e.target.value)} />
              </Field>
              <Field label="Custom signature" htmlFor="profile-signature" hint="Leave blank to generate a clean signature from the fields above." className="sm:col-span-2">
                <Textarea id="profile-signature" className="min-h-24" value={form.signature} onChange={(e) => set("signature", e.target.value)} />
              </Field>
              <Field label="Physical mailing address" htmlFor="profile-address" className="sm:col-span-2">
                <Textarea id="profile-address" className="min-h-16" value={form.physicalAddress} onChange={(e) => set("physicalAddress", e.target.value)} />
              </Field>
            </div>

            <div className="rounded-lg border border-line bg-surface-raised p-4">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-subtle">Signature Preview</p>
              <pre className="whitespace-pre-wrap break-words font-sans text-base leading-relaxed text-ink-muted">{preview}</pre>
            </div>

            <div className="flex justify-end">
              <Button variant="primary" type="submit" disabled={saving}>
                {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
                Save Profile
              </Button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
