"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, DatabaseZap, Loader2, Plus, Search, TestTube2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Field, Input, Select, Textarea } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { apiFetch, ApiError } from "@/lib/api";
import type { ScraperConfig, ScrapersResponse } from "@/types";

const DEFAULT_INPUT = `{
  "searchStringsArray": ["{{businessType}}"],
  "locationQuery": "{{location}}",
  "maxCrawledPlacesPerSearch": "{{limit}}",
  "language": "en",
  "website": "withWebsite",
  "skipClosedPlaces": true,
  "scrapeContacts": true
}`;

const DEFAULT_OUTPUT = `{
  "companyName": "title",
  "website": "website",
  "email": "emails.0",
  "phone": "phone",
  "address": "address",
  "city": "city",
  "state": "state",
  "country": "countryCode",
  "category": "categoryName",
  "googleMapsUrl": "url",
  "rating": "totalScore",
  "reviews": "reviewsCount"
}`;

const INSTAGRAM_PROFILE_INPUT = `{
  "usernames": ["instagram"],
  "resultsLimit": "{{limit}}",
  "proxyConfiguration": {
    "useApifyProxy": true
  }
}`;

const INSTAGRAM_PROFILE_OUTPUT = `{
  "companyName": "fullName",
  "website": "externalUrl",
  "email": "businessEmail",
  "phone": "businessPhoneNumber",
  "category": "businessCategoryName",
  "instagram": "url",
  "rating": "followersCount",
  "reviews": "postsCount"
}`;

const CAPABILITY_OPTIONS = [
  "Business Search",
  "Location Search",
  "Email Discovery",
  "Phone Discovery",
  "Website",
  "Reviews",
  "Google Maps URL",
  "Coordinates",
  "Social Profile",
];

const QUICK_ACTORS = [
  { label: "Google Maps Scraper", actorId: "compass/crawler-google-places" },
  { label: "Google Maps Email Scraper", actorId: "compass/crawler-google-places" },
  { label: "Google Maps Business Scraper", actorId: "compass/crawler-google-places" },
  { label: "Google Places Scraper", actorId: "compass/crawler-google-places" },
  { label: "Yelp Business Scraper", actorId: "tri_angle/yelp-scraper" },
  { label: "Contact Details Scraper", actorId: "apify/contact-details-scraper" },
  { label: "Website Content Crawler", actorId: "apify/website-content-crawler" },
  { label: "Instagram Profile Scraper", actorId: "apify/instagram-profile-scraper" },
];

interface StoreActor {
  id: string;
  name: string;
  actorId: string;
  developer: string;
  description: string;
  url: string;
  pricingModel: string | null;
}

function parseJson<T>(value: string, label: string): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    throw new Error(`${label} must be valid JSON.`);
  }
}

function statusTone(status: string) {
  if (status === "Connected" || status === "Active" || status === "Enabled") return "border-success/30 bg-success-soft text-success";
  if (status === "Disabled") return "border-line bg-surface text-ink-muted";
  if (status === "Not Tested") return "border-warning/30 bg-warning-soft text-warning";
  return "border-danger/30 bg-danger-soft text-danger";
}

export function ScrapersCard() {
  const [data, setData] = useState<ScrapersResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ScraperConfig | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    try {
      setData(await apiFetch<ScrapersResponse>("/api/scrapers"));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function activate(scraper: ScraperConfig) {
    setBusyId(scraper.id);
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/scrapers/${scraper.id}/activate`, { method: "POST" });
      setMessage(`${scraper.name} is enabled for new campaigns.`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to enable scraper");
    } finally {
      setBusyId(null);
    }
  }

  async function disable(scraper: ScraperConfig) {
    setBusyId(scraper.id);
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/scrapers/${scraper.id}/disable`, { method: "POST" });
      setMessage(`${scraper.name} is disabled for new campaigns.`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to disable scraper");
    } finally {
      setBusyId(null);
    }
  }

  async function test(scraper: ScraperConfig) {
    setBusyId(scraper.id);
    setError(null);
    setMessage(null);
    try {
      const result = await apiFetch<{ result: { leadsReturned: number; responseTimeMs: number } }>(
        `/api/scrapers/${scraper.id}/test`,
        { method: "POST" }
      );
      setMessage(`Scraper test successful: ${result.result.leadsReturned} leads in ${(result.result.responseTimeMs / 1000).toFixed(1)}s.`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Scraper test failed");
      await load();
    } finally {
      setBusyId(null);
    }
  }

  async function remove(scraper: ScraperConfig) {
    if (!confirm(`Delete scraper "${scraper.name}"?`)) return;
    setBusyId(scraper.id);
    try {
      await apiFetch(`/api/scrapers/${scraper.id}`, { method: "DELETE" });
      await load();
    } finally {
      setBusyId(null);
    }
  }

  const enabled = data?.enabledScrapers ?? [];
  const fallback = data?.fallbackScraper;
  const active = data?.activeScraper;

  return (
    <section className="rounded-xl border border-line bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-ink">Scrapers</h2>
          <p className="mt-1 text-sm text-ink-muted">Configure enabled lead sources available for new campaigns.</p>
        </div>
        <Button variant="primary" size="lg" className="h-10" onClick={() => { setEditing(null); setModalOpen(true); }}>
          <Plus size={14} />
          Add Scraper
        </Button>
      </div>

      <div className="space-y-5 border-t border-line p-5">
        {message && <div className="rounded-lg border border-success/30 bg-success-soft px-4 py-3 text-sm text-success">{message}</div>}
        {error && <div className="rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">{error}</div>}

        <div className="rounded-xl border border-accent-border bg-accent-soft/40 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-2xs font-semibold uppercase tracking-widest text-accent">Enabled Scrapers</p>
              <h3 className="mt-2 text-xl font-semibold text-ink">
                {loading ? "Loading..." : enabled.length > 0 ? `${enabled.length} scraper${enabled.length === 1 ? "" : "s"} enabled` : active?.name}
              </h3>
              <p className="mt-1 text-sm text-ink-muted">
                Apify · Actor: <span className="font-mono text-ink">{active?.actorId}</span>
              </p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {(active?.capabilities ?? []).map((cap) => (
                  <span key={cap} className="rounded-full border border-line bg-surface px-2 py-0.5 text-xs text-ink-muted">
                    {cap}
                  </span>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {active?.id && (
                <>
                  <Button size="sm" disabled={busyId === active.id} onClick={() => test(active as ScraperConfig)}>
                    {busyId === active.id ? <Loader2 size={13} className="animate-spin" /> : <TestTube2 size={13} />}
                    Test Scraper
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => {
                      setEditing(active as ScraperConfig);
                      setModalOpen(true);
                    }}
                  >
                    Manage
                  </Button>
                </>
              )}
              <span className="inline-flex items-center gap-1.5 rounded-full border border-success/30 bg-success-soft px-2.5 py-1 text-xs font-semibold text-success">
                <CheckCircle2 size={12} />
                {enabled.length > 0 ? "ENABLED" : "FALLBACK"}
              </span>
            </div>
          </div>
        </div>

        <div className="grid gap-3 xl:grid-cols-2">
          {(data?.scrapers ?? []).map((scraper) => (
            <article key={scraper.id} className="rounded-xl border border-line bg-surface-raised p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="truncate text-md font-semibold text-ink">{scraper.name}</h3>
                  <p className="mt-1 truncate text-sm text-ink-muted">Apify · {scraper.actorId}</p>
                </div>
                <span className={`shrink-0 rounded-full border px-2.5 py-1 text-xs font-semibold ${statusTone(scraper.isActive ? "Enabled" : "Disabled")}`}>
                  {scraper.isActive ? "Enabled" : "Disabled"}
                </span>
              </div>

              <div className="mt-3 flex flex-wrap gap-1.5">
                {scraper.capabilities.map((cap) => (
                  <span key={cap} className="rounded-full border border-line bg-surface px-2 py-0.5 text-xs text-ink-muted">
                    {cap}
                  </span>
                ))}
              </div>
              {scraper.lastError && <p className="mt-3 line-clamp-2 text-sm text-danger">{scraper.lastError}</p>}

              <div className="mt-4 flex flex-wrap gap-2">
                {scraper.isActive ? (
                  <Button size="sm" disabled={busyId === scraper.id} onClick={() => disable(scraper)}>
                    {busyId === scraper.id ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />}
                    Disable
                  </Button>
                ) : (
                  <Button size="sm" disabled={busyId === scraper.id} onClick={() => activate(scraper)}>
                    {busyId === scraper.id ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />}
                    Enable
                  </Button>
                )}
                <Button size="sm" disabled={busyId === scraper.id} onClick={() => test(scraper)}>
                  {busyId === scraper.id ? <Loader2 size={13} className="animate-spin" /> : <TestTube2 size={13} />}
                  Test
                </Button>
                <Button size="sm" onClick={() => { setEditing(scraper); setModalOpen(true); }}>
                  Edit
                </Button>
                <Button variant="danger-ghost" size="sm" disabled={busyId === scraper.id} onClick={() => remove(scraper)}>
                  <Trash2 size={13} />
                  Delete
                </Button>
              </div>
            </article>
          ))}
        </div>

        {!loading && (data?.scrapers.length ?? 0) === 0 && (
          <div className="rounded-xl border border-dashed border-line bg-surface-raised p-5 text-sm text-ink-muted">
            No database scrapers yet. The app is currently using the .env fallback actor.
          </div>
        )}
      </div>

      <ScraperModal open={modalOpen} scraper={editing} onOpenChange={setModalOpen} onSaved={async () => { setModalOpen(false); await load(); }} />
    </section>
  );
}

function ScraperModal({
  open,
  scraper,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  scraper: ScraperConfig | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [actorId, setActorId] = useState("");
  const [actorType, setActorType] = useState("Google Maps + Emails");
  const [description, setDescription] = useState("");
  const [apiToken, setApiToken] = useState("");
  const [capabilities, setCapabilities] = useState<string[]>(["Business Search", "Location Search", "Email Discovery", "Website", "Phone Discovery"]);
  const [inputJson, setInputJson] = useState(DEFAULT_INPUT);
  const [outputJson, setOutputJson] = useState(DEFAULT_OUTPUT);
  const [actorQuery, setActorQuery] = useState("google maps email scraper");
  const [actorResults, setActorResults] = useState<StoreActor[]>([]);
  const [actorSearching, setActorSearching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(scraper?.name ?? "");
    setActorId(scraper?.actorId ?? "");
    setActorType(scraper?.actorType ?? "Google Maps + Emails");
    setDescription(scraper?.description ?? "");
    setApiToken("");
    setCapabilities(scraper?.capabilities ?? ["Business Search", "Location Search", "Email Discovery", "Website", "Phone Discovery"]);
    setInputJson(JSON.stringify(scraper?.inputSchemaJson ?? JSON.parse(DEFAULT_INPUT), null, 2));
    setOutputJson(JSON.stringify(scraper?.outputMappingJson ?? JSON.parse(DEFAULT_OUTPUT), null, 2));
    setActorQuery("google maps email scraper");
    setActorResults([]);
    setError(null);
  }, [open, scraper]);

  function applyActor(actor: { name: string; actorId: string; description?: string }) {
    setName((current) => current || actor.name);
    setActorId(actor.actorId);
    if (actor.description) setDescription(actor.description.slice(0, 1000));
    const lower = `${actor.name} ${actor.actorId}`.toLowerCase();
    if (lower.includes("instagram") && lower.includes("profile")) {
      setActorType("Instagram Profile Scraper");
      setCapabilities(["Social Profile", "Website", "Email Discovery", "Phone Discovery"]);
      setInputJson(INSTAGRAM_PROFILE_INPUT);
      setOutputJson(INSTAGRAM_PROFILE_OUTPUT);
    } else if (lower.includes("email")) {
      setActorType("Google Maps + Emails");
      setCapabilities(["Business Search", "Location Search", "Email Discovery", "Website", "Phone Discovery"]);
      setInputJson(DEFAULT_INPUT);
      setOutputJson(DEFAULT_OUTPUT);
    } else if (lower.includes("yelp")) {
      setActorType("Yelp Business Scraper");
      setCapabilities(["Business Search", "Location Search", "Website", "Phone Discovery", "Reviews"]);
      setInputJson(DEFAULT_INPUT);
      setOutputJson(DEFAULT_OUTPUT);
    } else if (lower.includes("contact")) {
      setActorType("Contact Discovery");
      setCapabilities(["Email Discovery", "Phone Discovery", "Website Discovery"]);
      setInputJson(DEFAULT_INPUT);
      setOutputJson(DEFAULT_OUTPUT);
    } else {
      setActorType("Google Maps / Places");
      setCapabilities(["Business Search", "Location Search", "Website", "Phone Discovery", "Reviews"]);
      setInputJson(DEFAULT_INPUT);
      setOutputJson(DEFAULT_OUTPUT);
    }
  }

  async function searchActors(e?: React.FormEvent) {
    e?.preventDefault();
    if (!actorQuery.trim()) return;
    setActorSearching(true);
    setError(null);
    try {
      const data = await apiFetch<{ actors: StoreActor[] }>(
        `/api/scrapers/actors/search?q=${encodeURIComponent(actorQuery.trim())}`
      );
      setActorResults(data.actors);
      if (data.actors.length === 0) setError("No Apify actors found for this search.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not search Apify actors");
    } finally {
      setActorSearching(false);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await apiFetch(scraper ? `/api/scrapers/${scraper.id}` : "/api/scrapers", {
        method: scraper ? "PATCH" : "POST",
        body: JSON.stringify({
          name,
          provider: "apify",
          actorId,
          actorType,
          description,
          apiToken,
          capabilities,
          inputSchemaJson: parseJson<Record<string, unknown>>(inputJson, "Input Template"),
          outputMappingJson: parseJson<Record<string, string>>(outputJson, "Output Mapping"),
        }),
      });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={scraper ? "Edit Scraper" : "Add Scraper"}
      description="Store Apify actor settings securely and map actor data into lead fields."
      className="max-w-[760px]"
      footer={
        <>
          <Button disabled={saving} onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" type="submit" form="scraper-form" disabled={saving}>
            {saving && <Loader2 size={13} className="animate-spin" />}
            Save Scraper
          </Button>
        </>
      }
    >
      <form id="scraper-form" onSubmit={save} className="space-y-4">
        {error && <div className="rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">{error}</div>}
        <div className="grid gap-3 md:grid-cols-2">
          <div className="md:col-span-2 rounded-lg border border-line bg-surface-raised p-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-ink">Apify Actor Catalog</p>
                <p className="mt-1 text-xs text-ink-subtle">Search Apify Store, then click an actor to fill this scraper.</p>
              </div>
            </div>

            <Field label="Quick select" className="mt-3">
              <Select
                className="h-10"
                value=""
                onChange={(e) => {
                  const selected = QUICK_ACTORS.find((actor) => actor.actorId === e.target.value);
                  if (selected) applyActor({ name: selected.label, actorId: selected.actorId });
                }}
              >
                <option value="">Choose a common scraper...</option>
                {QUICK_ACTORS.map((actor) => (
                  <option key={`${actor.label}-${actor.actorId}`} value={actor.actorId}>
                    {actor.label} - {actor.actorId}
                  </option>
                ))}
              </Select>
            </Field>

            <div className="mt-3 flex gap-2">
              <Input
                className="h-10"
                value={actorQuery}
                onChange={(e) => setActorQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    searchActors();
                  }
                }}
                placeholder="Search Apify actors, e.g. Google Maps Email Scraper"
              />
              <Button
                type="button"
                onClick={() => searchActors()}
                disabled={actorSearching || !actorQuery.trim()}
                className="h-10"
              >
                {actorSearching ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
                Search
              </Button>
            </div>

            {actorResults.length > 0 && (
              <div className="scroll-thin mt-3 max-h-64 overflow-y-auto rounded-lg border border-line bg-surface">
                {actorResults.map((actor) => (
                  <button
                    key={actor.id}
                    type="button"
                    className="block w-full border-b border-line px-3 py-2.5 text-left last:border-b-0 hover:bg-surface-hover"
                    onClick={() => applyActor(actor)}
                  >
                    <span className="block text-sm font-semibold text-ink">{actor.name}</span>
                    <span className="mt-0.5 block font-mono text-xs text-accent">{actor.actorId}</span>
                    <span className="mt-1 line-clamp-2 text-xs text-ink-muted">
                      {actor.developer}
                      {actor.pricingModel ? ` · ${actor.pricingModel}` : ""}
                      {actor.description ? ` · ${actor.description}` : ""}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <Field label="Scraper Name">
            <Input className="h-10" value={name} onChange={(e) => setName(e.target.value)} required placeholder="Google Maps Email Scraper" />
          </Field>
          <Field label="Provider">
            <Select className="h-10" value="apify" disabled><option value="apify">Apify</option></Select>
          </Field>
          <Field label="Actor ID">
            <Input className="h-10 font-mono" value={actorId} onChange={(e) => setActorId(e.target.value)} required placeholder="owner/actor-name" />
          </Field>
          <Field label="Actor Type">
            <Input className="h-10" value={actorType} onChange={(e) => setActorType(e.target.value)} />
          </Field>
          <Field label="Apify Token" hint={scraper ? "Leave blank to keep the saved encrypted token." : "Encrypted before saving."} className="md:col-span-2">
            <Input className="h-10 font-mono" type="password" value={apiToken} onChange={(e) => setApiToken(e.target.value)} placeholder="********************************" />
          </Field>
          <Field label="Description" className="md:col-span-2">
            <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
        </div>

        <div className="rounded-lg border border-line bg-surface-raised p-3">
          <p className="text-sm font-medium text-ink">Capabilities</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {CAPABILITY_OPTIONS.map((cap) => {
              const active = capabilities.includes(cap);
              return (
                <button
                  key={cap}
                  type="button"
                  className={`rounded-full border px-2.5 py-1 text-xs font-medium ${active ? "border-accent-border bg-accent-soft text-accent" : "border-line text-ink-muted"}`}
                  onClick={() => setCapabilities(active ? capabilities.filter((item) => item !== cap) : [...capabilities, cap])}
                >
                  {cap}
                </button>
              );
            })}
          </div>
        </div>

        <details className="rounded-lg border border-line bg-surface-raised p-3" open>
          <summary className="cursor-pointer text-sm font-semibold text-ink">Advanced Input / Output Mapping</summary>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <Field label="Input Template" hint="Supports {{businessType}}, {{location}}, {{country}}, {{state}}, {{city}}, {{limit}}, {{searchTerms}}.">
              <Textarea className="font-mono text-xs" rows={12} value={inputJson} onChange={(e) => setInputJson(e.target.value)} />
            </Field>
            <Field label="Output Mapping" hint="Map internal lead fields to actor result paths, e.g. emails.0.">
              <Textarea className="font-mono text-xs" rows={12} value={outputJson} onChange={(e) => setOutputJson(e.target.value)} />
            </Field>
          </div>
        </details>

        <div className="flex gap-2 rounded-lg border border-line bg-surface-raised px-4 py-3 text-sm text-ink-muted">
          <DatabaseZap size={15} className="mt-0.5 shrink-0" />
          Tokens are encrypted in the database. The browser only receives masked token status.
        </div>
      </form>
    </Modal>
  );
}
