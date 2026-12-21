"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Building2,
  ChevronRight,
  Globe,
  Loader2,
  MapPin,
  Pencil,
  Plus,
  Search,
  Sliders,
  Sparkles,
  Target,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ErrorState } from "@/components/ui/EmptyState";
import { Field, Input, Select, Textarea } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { SearchableDropdown, type DropdownOption } from "@/components/ui/SearchableDropdown";
import { apiFetch, ApiError } from "@/lib/api";
import type { Campaign, EmailDetailLevel, EmailTone, OutreachStrategy, ScraperConfig, ScrapersResponse, CampaignChannel, WhatsAppAccount, OutreachProfile } from "@/types";
import { COUNTRIES, REGIONS_BY_COUNTRY, buildLocationString } from "./locationData";
import { BUSINESS_CATEGORIES, ALL_BUSINESS_TYPES } from "./businessData";
import { suggestKeywords } from "@/components/leadDatabase/keywordSuggestions";

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Types                                                                       */
/* ─────────────────────────────────────────────────────────────────────────── */

export interface CampaignDraft {
  name: string;
  id?: string;
  description?: string | null;
  industry: string;
  location: string;
  searchKeywords?: string[] | null;
  targetLeadCount: number;
  emailSubjectTemplate?: string | null;
  emailBodyTemplate?: string | null;
  senderName?: string | null;
  outreachStrategy?: OutreachStrategy;
  customPitch?: string | null;
  emailDetailLevel?: EmailDetailLevel;
  emailTone?: EmailTone;
  customTone?: string | null;
  scraperConfigId?: string | null;
  discoveryMode?: "apify" | "search_capture" | "lead_database";
  channel?: CampaignChannel;
  requireApproval?: boolean;
  whatsappAccountId?: string | null;
  outreachProfileId?: string | null;
}

/** Lead Source value for search-capture campaigns (not a scraper config id). */
const SEARCH_CAPTURE = "__search_capture__";
/** Lead Source value for campaigns filled from the Lead Database. */
const LEAD_DATABASE = "__lead_database__";

function sourceValueFor(mode?: string, scraperConfigId?: string | null) {
  if (mode === "search_capture") return SEARCH_CAPTURE;
  if (mode === "lead_database") return LEAD_DATABASE;
  return scraperConfigId ?? "default";
}

const EMPTY: CampaignDraft = {
  name: "",
  industry: "",
  location: "",
  targetLeadCount: 20,
};

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Option builders                                                             */
/* ─────────────────────────────────────────────────────────────────────────── */

const COUNTRY_OPTIONS: DropdownOption[] = COUNTRIES.map((c) => ({
  value: c.code,
  label: c.name,
  prefix: c.flag,
}));

function buildRegionOptions(countryCode: string): DropdownOption[] {
  const regions = REGIONS_BY_COUNTRY[countryCode] ?? [];
  return regions.map((r) => ({
    value: r.name,
    label: r.name,
  }));
}

function buildBusinessOptions(): DropdownOption[] {
  return BUSINESS_CATEGORIES.flatMap((cat) =>
    cat.types.map((t) => ({
      value: t,
      label: t,
      group: cat.group,
    })),
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Step indicator                                                              */
/* ─────────────────────────────────────────────────────────────────────────── */

function StepDot({ active, done }: { active: boolean; done: boolean }) {
  return (
    <span
      className={[
        "h-2 w-2 rounded-full transition-all duration-300",
        done ? "bg-accent" : active ? "bg-accent/60 ring-2 ring-accent/30" : "bg-line-strong",
      ].join(" ")}
    />
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Query preview chip                                                          */
/* ─────────────────────────────────────────────────────────────────────────── */

function QueryPreview({
  industry,
  location,
}: {
  industry: string;
  location: string;
}) {
  if (!industry && !location) return null;

  const parts: string[] = [];
  if (industry) parts.push(industry);
  if (location) parts.push(`in ${location}`);

  return (
    <div className="flex items-start gap-2 rounded-lg border border-accent-border bg-accent-soft px-3 py-2.5">
      <Search size={13} className="mt-0.5 shrink-0 text-accent" />
      <div className="min-w-0">
        <p className="text-2xs font-semibold uppercase tracking-widest text-accent">
          Google Search Query
        </p>
        <p className="mt-0.5 truncate text-sm font-medium text-ink">
          &ldquo;{parts.join(" ")}&rdquo;
        </p>
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Main modal                                                                  */
/* ─────────────────────────────────────────────────────────────────────────── */

/* ── New-campaign draft, kept in this browser so an accidental close loses nothing ── */
const DRAFT_KEY = "leadgen:new-campaign-draft:v1";

interface FormDraft {
  campaignName: string;
  countryCode: string;
  regionName: string;
  businessType: string;
  customBusiness: string;
  useCustomBusiness: boolean;
  targetLeadCount: number;
  scraperConfigId: string;
  description: string;
  searchKeywords: string;
  senderName: string;
  emailSubjectTemplate: string;
  emailBodyTemplate: string;
  outreachStrategy: OutreachStrategy;
  customPitch: string;
  emailDetailLevel: EmailDetailLevel;
  emailTone: EmailTone;
  customTone: string;
  channel: CampaignChannel;
  requireApproval: boolean;
  whatsappAccountId: string;
  outreachProfileId: string;
}

function readDraft(): FormDraft | null {
  try {
    const raw = window.localStorage.getItem(DRAFT_KEY);
    return raw ? (JSON.parse(raw) as FormDraft) : null;
  } catch {
    return null;
  }
}

function writeDraft(d: FormDraft | null) {
  try {
    if (d) window.localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
    else window.localStorage.removeItem(DRAFT_KEY);
  } catch {
    /* storage full or blocked: the form still works, just without a saved draft */
  }
}

export function NewCampaignModal({
  open,
  onOpenChange,
  initial,
  onCreated,
  mode = "create",
  defaultDiscoveryMode,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial?: CampaignDraft | null;
  onCreated: (campaign: Campaign) => void;
  mode?: "create" | "edit";
  /** Preselected Lead Source for a new campaign. */
  defaultDiscoveryMode?: "apify" | "search_capture" | "lead_database";
}) {
  /* ── form state ── */
  const [campaignName, setCampaignName] = useState("");
  const [countryCode, setCountryCode] = useState("");
  const [regionName, setRegionName] = useState("");
  const [businessType, setBusinessType] = useState("");
  const [customBusiness, setCustomBusiness] = useState("");
  const [useCustomBusiness, setUseCustomBusiness] = useState(false);
  const [targetLeadCount, setTargetLeadCount] = useState(20);
  const [scraperConfigId, setScraperConfigId] = useState<string>("default");
  const [description, setDescription] = useState("");
  const [searchKeywords, setSearchKeywords] = useState("");
  const [senderName, setSenderName] = useState("");
  const [emailSubjectTemplate, setEmailSubjectTemplate] = useState("");
  const [emailBodyTemplate, setEmailBodyTemplate] = useState("");
  const [outreachStrategy, setOutreachStrategy] = useState<OutreachStrategy>("website_redesign");
  const [customPitch, setCustomPitch] = useState("");
  const [emailDetailLevel, setEmailDetailLevel] = useState<EmailDetailLevel>("detailed");
  const [emailTone, setEmailTone] = useState<EmailTone>("consultative");
  const [customTone, setCustomTone] = useState("");
  const [channel, setChannel] = useState<CampaignChannel>("EMAIL");
  const [requireApproval, setRequireApproval] = useState(true);
  const [whatsappAccountId, setWhatsappAccountId] = useState("");
  const [outreachProfileId, setOutreachProfileId] = useState("");
  const [waAccounts, setWaAccounts] = useState<WhatsAppAccount[]>([]);
  const [profiles, setProfiles] = useState<OutreachProfile[]>([]);
  const [scrapers, setScrapers] = useState<ScraperConfig[]>([]);
  const [activeScraperName, setActiveScraperName] = useState("Environment fallback");
  const previousCountryCode = useRef("");
  /** Only a brand-new campaign keeps a draft (not edit / duplicate). */
  const usesDraft = mode === "create" && !initial;
  const skipNextSave = useRef(false);
  const [draftRestored, setDraftRestored] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generatingDescription, setGeneratingDescription] = useState(false);

  /* ── derived values ── */
  const countryName = useMemo(
    () => COUNTRIES.find((c) => c.code === countryCode)?.name ?? "",
    [countryCode],
  );

  const regionOptions = useMemo(
    () => buildRegionOptions(countryCode),
    [countryCode],
  );

  const businessOptions = useMemo(buildBusinessOptions, []);

  /** The industry string that goes to the API */
  const effectiveIndustry = useCustomBusiness ? customBusiness.trim() : businessType;

  /** The location string that goes to the API */
  const effectiveLocation = buildLocationString(countryName, regionName);

  const keywordList = useMemo(
    () => searchKeywords.split(",").map((k) => k.trim()).filter(Boolean),
    [searchKeywords],
  );

  const keywordSuggestions = useMemo(
    () => suggestKeywords(effectiveIndustry, keywordList),
    [effectiveIndustry, keywordList],
  );

  function addSearchKeywords(raw: string | string[]) {
    const incoming = (Array.isArray(raw) ? raw : raw.split(","))
      .map((k) => k.trim())
      .filter(Boolean);
    if (!incoming.length) return;
    const seen = new Set(keywordList.map((k) => k.toLowerCase()));
    const next = [...keywordList];
    for (const k of incoming) {
      const key = k.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        next.push(k);
      }
    }
    setSearchKeywords(next.join(", "));
  }

  /* ── preview query ── */
  const queryPreview = useMemo(() => {
    const parts: string[] = [];
    if (effectiveIndustry) parts.push(effectiveIndustry);
    if (effectiveLocation) parts.push(`in ${effectiveLocation}`);
    return parts.join(" ");
  }, [effectiveIndustry, effectiveLocation]);

  /* ── step completion indicators ── */
  const stepCountry = !!countryCode;
  const stepState = stepCountry && (regionOptions.length === 0 || !!regionName);
  const stepBusiness = !!(effectiveIndustry);
  const stepCount = targetLeadCount >= 1;

  /* ── reset on open/close ── */
  useEffect(() => {
    if (!open) return;
    if (initial) {
      // Restore from duplicate — best-effort: map location back if it matches "Region, Country"
      const [maybeRegion, maybeCountry] = (initial.location ?? "")
        .split(",")
        .map((s) => s.trim());

      const matchedCountry = COUNTRIES.find((c) => c.name === maybeCountry);
      if (matchedCountry) {
        previousCountryCode.current = matchedCountry.code;
        setCountryCode(matchedCountry.code);
        setRegionName(maybeRegion ?? "");
      } else {
        // Might be just a country name
        const matchedAsCountry = COUNTRIES.find((c) => c.name === maybeRegion);
        previousCountryCode.current = matchedAsCountry?.code ?? "";
        setCountryCode(matchedAsCountry?.code ?? "");
        setRegionName("");
      }

      const isKnown = ALL_BUSINESS_TYPES.includes(initial.industry);
      setBusinessType(isKnown ? initial.industry : "");
      setCustomBusiness(isKnown ? "" : initial.industry);
      setUseCustomBusiness(!isKnown);
      setCampaignName(initial.name ?? "");
      setTargetLeadCount(initial.targetLeadCount ?? 20);
      setScraperConfigId(sourceValueFor(initial.discoveryMode, initial.scraperConfigId));
      setDescription(initial.description ?? "");
      setSearchKeywords((initial.searchKeywords ?? []).join(", "));
      setSenderName(initial.senderName ?? "");
      setEmailSubjectTemplate(initial.emailSubjectTemplate ?? "");
      setEmailBodyTemplate(initial.emailBodyTemplate ?? "");
      setOutreachStrategy(initial.outreachStrategy ?? "website_redesign");
      setCustomPitch(initial.customPitch ?? "");
      setEmailDetailLevel(initial.emailDetailLevel ?? "detailed");
      setEmailTone(initial.emailTone ?? "consultative");
      setCustomTone(initial.customTone ?? "");
      setChannel(initial.channel ?? "EMAIL");
      setRequireApproval(initial.requireApproval ?? false);
      setWhatsappAccountId(initial.whatsappAccountId ?? "");
      setOutreachProfileId(initial.outreachProfileId ?? "");
    } else {
      const draft = mode === "create" ? readDraft() : null;
      applyForm({ ...emptyForm(), ...(draft ?? {}) });
      setDraftRestored(Boolean(draft));
      skipNextSave.current = true; // don't overwrite the draft with the pre-restore values
    }
    setError(null);
  }, [open, initial, defaultDiscoveryMode]); // eslint-disable-line react-hooks/exhaustive-deps

  function emptyForm(): FormDraft {
    return {
      campaignName: "",
      countryCode: "",
      regionName: "",
      businessType: "",
      customBusiness: "",
      useCustomBusiness: false,
      targetLeadCount: 20,
      scraperConfigId: sourceValueFor(defaultDiscoveryMode),
      description: "",
      searchKeywords: "",
      senderName: "",
      emailSubjectTemplate: "",
      emailBodyTemplate: "",
      outreachStrategy: "website_redesign",
      customPitch: "",
      emailDetailLevel: "detailed",
      emailTone: "consultative",
      customTone: "",
      channel: "EMAIL",
      requireApproval: true,
      whatsappAccountId: "",
      outreachProfileId: "",
    };
  }

  function applyForm(f: FormDraft) {
    previousCountryCode.current = f.countryCode;
    setCampaignName(f.campaignName);
    setCountryCode(f.countryCode);
    setRegionName(f.regionName);
    setBusinessType(f.businessType);
    setCustomBusiness(f.customBusiness);
    setUseCustomBusiness(f.useCustomBusiness);
    setTargetLeadCount(f.targetLeadCount);
    setScraperConfigId(f.scraperConfigId);
    setDescription(f.description);
    setSearchKeywords(f.searchKeywords);
    setSenderName(f.senderName);
    setEmailSubjectTemplate(f.emailSubjectTemplate);
    setEmailBodyTemplate(f.emailBodyTemplate);
    setOutreachStrategy(f.outreachStrategy);
    setCustomPitch(f.customPitch);
    setEmailDetailLevel(f.emailDetailLevel);
    setEmailTone(f.emailTone);
    setCustomTone(f.customTone);
    setChannel(f.channel);
    setRequireApproval(f.requireApproval);
    setWhatsappAccountId(f.whatsappAccountId);
    setOutreachProfileId(f.outreachProfileId);
  }

  function clearForm() {
    writeDraft(null);
    applyForm(emptyForm());
    setDraftRestored(false);
    setError(null);
  }

  /* ── keep the draft saved while typing (new campaigns only) ── */
  const formSnapshot: FormDraft = {
    campaignName, countryCode, regionName, businessType, customBusiness, useCustomBusiness, targetLeadCount, scraperConfigId,
    description, searchKeywords, senderName, emailSubjectTemplate, emailBodyTemplate, outreachStrategy, customPitch,
    emailDetailLevel, emailTone, customTone, channel, requireApproval, whatsappAccountId, outreachProfileId,
  };
  const snapshotJson = JSON.stringify(formSnapshot);
  useEffect(() => {
    if (!open || !usesDraft) return;
    if (skipNextSave.current) {
      skipNextSave.current = false;
      return;
    }
    const t = setTimeout(() => {
      // An untouched form is not a draft.
      writeDraft(snapshotJson === JSON.stringify(emptyForm()) ? null : formSnapshot);
    }, 300);
    return () => clearTimeout(t);
  }, [snapshotJson, open, usesDraft]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    apiFetch<{ accounts: WhatsAppAccount[] }>("/api/whatsapp/accounts")
      .then((d) => setWaAccounts(d.accounts))
      .catch(() => setWaAccounts([]));
    apiFetch<{ profiles: OutreachProfile[] }>("/api/outreach-profile/profiles")
      .then((d) => setProfiles(d.profiles))
      .catch(() => setProfiles([]));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    apiFetch<ScrapersResponse>("/api/scrapers")
      .then((data) => {
        setScrapers(data.scrapers);
        setActiveScraperName(data.activeScraper?.name ?? "Environment fallback");
      })
      .catch(() => {
        setScrapers([]);
        setActiveScraperName("Environment fallback");
      });
  }, [open]);

  /* ── clear region when country changes ── */
  useEffect(() => {
    if (!open) return;
    if (previousCountryCode.current === countryCode) return;
    previousCountryCode.current = countryCode;
    setRegionName("");
  }, [countryCode, open]);

  /* ── auto-name from selections ── */
  useEffect(() => {
    if (campaignName) return; // don't overwrite if user typed something
    const parts: string[] = [];
    if (effectiveIndustry) parts.push(effectiveIndustry);
    if (regionName) parts.push(regionName);
    else if (countryName) parts.push(countryName);
    if (parts.length > 0) setCampaignName(parts.join(" – ") + " Leads");
  }, [effectiveIndustry, regionName, countryName]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ── submit ── */
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!effectiveIndustry) {
      setError("Please select or enter a business type.");
      return;
    }
    if (!countryCode) {
      setError("Please select a country.");
      return;
    }

    setSaving(true);
    setError(null);

    const payload: CampaignDraft = {
      name: campaignName.trim() || queryPreview,
      description: description.trim() || null,
      industry: effectiveIndustry,
      location: effectiveLocation,
      searchKeywords: searchKeywords
        .split(",")
        .map((keyword) => keyword.trim())
        .filter(Boolean),
      targetLeadCount,
      senderName: senderName.trim() || null,
      emailSubjectTemplate: emailSubjectTemplate.trim() || null,
      emailBodyTemplate: emailBodyTemplate.trim() || null,
      outreachStrategy,
      customPitch: customPitch.trim() || null,
      emailDetailLevel,
      emailTone,
      customTone: customTone.trim() || null,
      scraperConfigId: ["default", SEARCH_CAPTURE, LEAD_DATABASE].includes(scraperConfigId) ? null : scraperConfigId,
      discoveryMode: scraperConfigId === SEARCH_CAPTURE ? "search_capture" : scraperConfigId === LEAD_DATABASE ? "lead_database" : "apify",
      channel,
      requireApproval: channel === "EMAIL" ? requireApproval : true,
      whatsappAccountId: channel === "EMAIL" ? null : whatsappAccountId || null,
      outreachProfileId: outreachProfileId || null,
    };

    try {
      const data = await apiFetch<{ campaign: Campaign }>(mode === "edit" && initial?.id ? `/api/campaigns/${initial.id}` : "/api/campaigns", {
        method: mode === "edit" ? "PATCH" : "POST",
        body: JSON.stringify(payload),
      });
      if (usesDraft) {
        writeDraft(null);
        setDraftRestored(false);
      }
      onCreated(data.campaign);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : mode === "edit" ? "Failed to save campaign" : "Failed to create campaign");
    } finally {
      setSaving(false);
    }
  }

  async function generateDescription() {
    const name = campaignName.trim() || queryPreview;
    if (!name) {
      setError("Add a campaign name (or pick a business type/location) before generating a description.");
      return;
    }
    setGeneratingDescription(true);
    setError(null);
    try {
      const data = await apiFetch<{ description: string }>("/api/campaigns/generate-description", {
        method: "POST",
        body: JSON.stringify({
          name,
          industry: effectiveIndustry,
          location: effectiveLocation,
          searchKeywords: searchKeywords
            .split(",")
            .map((keyword) => keyword.trim())
            .filter(Boolean),
        }),
      });
      setDescription(data.description);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to generate description");
    } finally {
      setGeneratingDescription(false);
    }
  }

  /* ─────────────────────────────────────────────────────────────────────── */
  /*  Render                                                                  */
  /* ─────────────────────────────────────────────────────────────────────── */
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={mode === "edit" ? "Edit Campaign" : initial ? "Duplicate Campaign" : "New Campaign"}
      description="Configure your lead generation campaign."
      className="max-w-[580px]"
      footer={
        <>
          {usesDraft && draftRestored ? (
            <span className="flex flex-1 items-center gap-2 text-xs text-ink-subtle">
              Draft restored
              <button type="button" className="text-accent hover:underline" onClick={clearForm} disabled={saving}>
                Clear form
              </button>
            </span>
          ) : (
            <span className="flex-1" />
          )}
          <Button onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            form="new-campaign-form"
            disabled={saving || !effectiveIndustry || !countryCode}
            className="gap-2"
          >
            {saving ? (
              <>
                <Loader2 size={12} className="animate-spin" />
                {mode === "edit" ? "Saving..." : "Creating..."}
              </>
            ) : (
              <>
                <Sparkles size={13} />
                {mode === "edit" ? "Save Changes" : "Create Campaign"}
              </>
            )}
          </Button>
        </>
      }
    >
      <form id="new-campaign-form" onSubmit={submit} className="space-y-5">
        {error && <ErrorState message={error} />}

        {/* ── Progress dots ── */}
        <div className="flex items-center gap-1.5">
          <StepDot active={!stepCountry} done={stepCountry} />
          <StepDot active={stepCountry && !stepState} done={stepState} />
          <StepDot active={stepState && !stepBusiness} done={stepBusiness} />
          <StepDot active={stepBusiness && !stepCount} done={stepCount} />
          <span className="ml-auto text-xs text-ink-subtle">
            {[stepCountry, stepState, stepBusiness, stepCount].filter(Boolean).length} / 4 steps
            complete
          </span>
        </div>

        {/* ── LOCATION SECTION ── */}
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Globe size={14} className="shrink-0 text-accent" />
            <span className="text-sm font-semibold text-ink">Location</span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {/* Country */}
            <Field label="Country" htmlFor="c-country" className="col-span-1">
              <SearchableDropdown
                id="c-country"
                placeholder="Select country…"
                searchPlaceholder="Search countries…"
                options={COUNTRY_OPTIONS}
                value={countryCode}
                onChange={setCountryCode}
              />
            </Field>

            <Field
              label="Lead Source"
              htmlFor="c-scraper"
              hint={
                scraperConfigId === SEARCH_CAPTURE
                  ? "Search Google in your own Chrome and capture result pages with the extension; websites are then crawled for contacts."
                  : scraperConfigId === LEAD_DATABASE
                    ? "Start runs Lead Discovery for this industry and location and adds qualified businesses with a usable email as they are found (live log in the campaign). Leads you add by hand from Leads Database are used instead."
                    : "Default follows the active scraper from Settings."
              }
              className="col-span-2"
            >
              <Select
                id="c-scraper"
                className="h-10"
                value={scraperConfigId}
                onChange={(e) => setScraperConfigId(e.target.value)}
              >
                <option value={LEAD_DATABASE}>Lead Database — find leads with Lead Discovery (or use ones you picked)</option>
                <option value={SEARCH_CAPTURE}>Google Search — Chrome extension + website crawler</option>
                <option value="default">Default Scraper — {activeScraperName}</option>
                {scrapers
                  .filter((scraper) =>
                    scraper.capabilities.some((cap) =>
                      ["Business Search", "Location Search", "Email Discovery", "Website Discovery"].includes(cap)
                    )
                  )
                  .map((scraper) => (
                    <option key={scraper.id} value={scraper.id}>
                      {scraper.name} — {scraper.actorId}
                    </option>
                  ))}
              </Select>
            </Field>

            {/* State / Province */}
            <Field
              label={
                countryCode === "US"
                  ? "State"
                  : countryCode === "CA"
                    ? "Province"
                    : "Region / State"
              }
              htmlFor="c-region"
              className="col-span-1"
            >
              <SearchableDropdown
                id="c-region"
                placeholder={
                  !countryCode
                    ? "Select country first"
                    : regionOptions.length === 0
                      ? "No regions available"
                      : "Select region…"
                }
                searchPlaceholder="Search regions…"
                options={regionOptions}
                value={regionName}
                onChange={setRegionName}
                disabled={!countryCode || regionOptions.length === 0}
              />
            </Field>

          </div>

          {/* Location chip */}
          {effectiveLocation && (
            <div className="flex items-center gap-2">
              <MapPin size={12} className="shrink-0 text-ink-subtle" />
              <span className="rounded-full border border-line bg-surface-raised px-2.5 py-0.5 text-xs font-medium text-ink">
                {effectiveLocation}
              </span>
            </div>
          )}
        </section>

        {/* ── DIVIDER ── */}
        <div className="border-t border-line" />

        {/* ── BUSINESS TYPE SECTION ── */}
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Building2 size={14} className="shrink-0 text-accent" />
            <span className="text-sm font-semibold text-ink">Business Type</span>
          </div>

          {!useCustomBusiness ? (
            <>
              <Field label="Select business type" htmlFor="c-business">
                <SearchableDropdown
                  id="c-business"
                  placeholder="Search categories…"
                  searchPlaceholder="e.g. Roofing, HVAC, Dentists…"
                  options={businessOptions}
                  value={businessType}
                  onChange={setBusinessType}
                />
              </Field>
              <button
                type="button"
                onClick={() => {
                  setUseCustomBusiness(true);
                  setBusinessType("");
                }}
                className="flex items-center gap-1.5 text-xs text-ink-subtle underline-offset-2 hover:text-ink hover:underline"
              >
                <Pencil size={11} />
                My business type isn&apos;t listed — enter manually
              </button>
            </>
          ) : (
            <>
              <Field
                label="Custom business type"
                htmlFor="c-custom-business"
                hint="Used as the Google Maps search term."
              >
                <Input
                  id="c-custom-business"
                  className="h-10"
                  value={customBusiness}
                  onChange={(e) => setCustomBusiness(e.target.value)}
                  placeholder="e.g. Solar Panel Installers"
                  autoFocus
                />
              </Field>
              <button
                type="button"
                onClick={() => {
                  setUseCustomBusiness(false);
                  setCustomBusiness("");
                }}
                className="flex items-center gap-1.5 text-xs text-ink-subtle underline-offset-2 hover:text-ink hover:underline"
              >
                <ChevronRight size={11} className="-rotate-90" />
                Back to categories
              </button>
            </>
          )}

          {/* Business chip */}
          {effectiveIndustry && (
            <div className="flex items-center gap-2">
              <Target size={12} className="shrink-0 text-ink-subtle" />
              <span className="rounded-full border border-line bg-surface-raised px-2.5 py-0.5 text-xs font-medium text-ink">
                {effectiveIndustry}
              </span>
            </div>
          )}
        </section>

        {/* ── DIVIDER ── */}
        <div className="border-t border-line" />

        {/* ── QUERY PREVIEW ── */}
        <QueryPreview industry={effectiveIndustry} location={effectiveLocation} />

        {/* ── CAMPAIGN SETTINGS SECTION ── */}
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Sliders size={14} className="shrink-0 text-accent" />
            <span className="text-sm font-semibold text-ink">Campaign Settings</span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {/* Campaign name */}
            <Field label="Campaign name" htmlFor="c-name" className="col-span-2">
              <Input
                id="c-name"
                className="h-10"
                value={campaignName}
                onChange={(e) => setCampaignName(e.target.value)}
                placeholder="e.g. Roofing Leads – Texas"
                required
              />
            </Field>

            <Field
              label="Description"
              htmlFor="c-description"
              className="col-span-2"
              action={
                <Button type="button" variant="ghost" size="sm" onClick={generateDescription} disabled={generatingDescription}>
                  {generatingDescription ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                  {generatingDescription ? "Writing…" : "Write with AI"}
                </Button>
              }
            >
              <Textarea
                id="c-description"
                className="min-h-20"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional internal notes for this campaign"
              />
            </Field>

            <Field
              label="Search keywords"
              htmlFor="c-keywords"
              hint="Comma-separated alternates used for campaign context and run snapshots."
              className="col-span-2"
            >
              <div className="space-y-2">
                <Input
                  id="c-keywords"
                  className="h-10"
                  value={searchKeywords}
                  onChange={(e) => setSearchKeywords(e.target.value)}
                  placeholder={keywordSuggestions[0] ? `e.g. ${keywordSuggestions.slice(0, 3).join(", ")}` : "Pick a business type above for suggestions"}
                />
                {keywordSuggestions.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-ink-subtle">Suggestions:</span>
                    {keywordSuggestions.map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => addSearchKeywords(k)}
                        className="inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-sm text-ink-muted transition-colors hover:border-accent hover:text-ink"
                      >
                        <Plus size={11} /> {k}
                      </button>
                    ))}
                    {keywordSuggestions.length > 1 && (
                      <button
                        type="button"
                        onClick={() => addSearchKeywords(keywordSuggestions)}
                        className="text-xs text-accent hover:underline"
                      >
                        Add all
                      </button>
                    )}
                  </div>
                )}
              </div>
            </Field>

            {/* Lead count */}
            <Field
              label="Target lead count"
              htmlFor="c-count"
              hint="Campaign stops early if fewer matches exist."
              className="col-span-2"
            >
              <div className="flex items-center gap-3">
                <Input
                  id="c-count"
                  className="h-10 w-28 tabular"
                  type="number"
                  min={1}
                  max={50000}
                  value={targetLeadCount}
                  onChange={(e) =>
                    setTargetLeadCount(parseInt(e.target.value, 10) || 1)
                  }
                  required
                />
                {/* Quick presets */}
                <div className="flex gap-1.5">
                  {[20, 50, 100, 500].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setTargetLeadCount(n)}
                      className={[
                        "rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                        targetLeadCount === n
                          ? "border-accent-border bg-accent-soft text-accent"
                          : "border-line bg-surface-raised text-ink-muted hover:border-line-strong hover:text-ink",
                      ].join(" ")}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>
            </Field>

            <Field
              label="Outreach channel"
              htmlFor="c-channel"
              className="col-span-2"
              hint="Adding leads never sends. WhatsApp messages go only to numbers with recorded consent, after you approve each one."
            >
              <Select id="c-channel" className="h-10" value={channel} onChange={(e) => setChannel(e.target.value as CampaignChannel)}>
                <option value="EMAIL">Email</option>
                <option value="WHATSAPP">WhatsApp</option>
                <option value="MULTI_CHANNEL">Email + WhatsApp</option>
              </Select>
            </Field>

            <Field
              label="AI outreach profile"
              htmlFor="c-profile"
              className="col-span-2"
              hint={profiles.length === 0 ? "No profiles yet — create one in Settings → AI Outreach Profiles to pitch your own products." : "The AI writes each message from this profile and the lead's website."}
            >
              <Select id="c-profile" className="h-10" value={outreachProfileId} onChange={(e) => setOutreachProfileId(e.target.value)}>
                <option value="">{channel === "EMAIL" ? "None — use the outreach strategy below" : "Default profile"}</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label || p.companyName || p.fullName}
                    {p.missingForPitch?.length ? " (incomplete)" : ""}
                  </option>
                ))}
              </Select>
            </Field>

            {channel !== "EMAIL" && (
              <Field label="WhatsApp account" htmlFor="c-wa" className="col-span-2" hint={waAccounts.length === 0 ? "Add one under WhatsApp Integration; you can also pick it later." : undefined}>
                <Select id="c-wa" className="h-10" value={whatsappAccountId} onChange={(e) => setWhatsappAccountId(e.target.value)}>
                  <option value="">Choose later</option>
                  {waAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label} · {a.provider === "BAILEYS" ? "Baileys" : "Cloud API"} · {a.status.toLowerCase()}
                    </option>
                  ))}
                </Select>
              </Field>
            )}

            <label className="col-span-2 flex items-start gap-2 text-md text-ink">
              <input type="checkbox" className="mt-1" checked={requireApproval || channel !== "EMAIL"} disabled={channel !== "EMAIL"} onChange={(e) => setRequireApproval(e.target.checked)} />
              <span>
                Review every generated email before it is sent
                <span className="block text-sm text-ink-subtle">
                  {channel === "EMAIL" ? "Preview, edit, approve or reject each email in the campaign's Outreach tab." : "WhatsApp drafts always need approval."}
                </span>
              </span>
            </label>

            <Field label="Sender name" htmlFor="c-sender" className="col-span-2">
              <Input
                id="c-sender"
                className="h-10"
                value={senderName}
                onChange={(e) => setSenderName(e.target.value)}
                placeholder="Defaults to SMTP sender name"
              />
            </Field>

            <Field label="Outreach strategy" htmlFor="c-outreach-strategy" className="col-span-2">
              <Select
                id="c-outreach-strategy"
                className="h-10"
                value={outreachStrategy}
                onChange={(e) => setOutreachStrategy(e.target.value as OutreachStrategy)}
              >
                <option value="auto">Auto / AI decides</option>
                <option value="website_redesign">Website redesign / conversion focused</option>
                <option value="conversion_optimization">Conversion optimization</option>
                <option value="website_modernization">Website modernization</option>
                <option value="mobile_ux">Mobile UX</option>
                <option value="performance">Performance</option>
                <option value="technical_issues">Technical issues</option>
                <option value="custom">Custom pitch</option>
              </Select>
            </Field>

            {outreachStrategy === "custom" && (
              <Field label="Custom pitch" htmlFor="c-custom-pitch" className="col-span-2">
                <Textarea
                  id="c-custom-pitch"
                  className="min-h-20"
                  value={customPitch}
                  onChange={(e) => setCustomPitch(e.target.value)}
                  placeholder="We redesign contractor websites to make services clearer and increase calls or estimate requests."
                />
              </Field>
            )}

            <Field label="Email detail level" htmlFor="c-detail-level">
              <Select
                id="c-detail-level"
                className="h-10"
                value={emailDetailLevel}
                onChange={(e) => setEmailDetailLevel(e.target.value as EmailDetailLevel)}
              >
                <option value="concise">Concise</option>
                <option value="standard">Standard</option>
                <option value="detailed">Detailed</option>
              </Select>
            </Field>

            <Field label="Tone" htmlFor="c-email-tone">
              <Select
                id="c-email-tone"
                className="h-10"
                value={emailTone}
                onChange={(e) => setEmailTone(e.target.value as EmailTone)}
              >
                <option value="professional">Professional</option>
                <option value="consultative">Consultative</option>
                <option value="friendly_professional">Friendly professional</option>
                <option value="direct">Direct</option>
                <option value="custom">Custom</option>
              </Select>
            </Field>

            {emailTone === "custom" && (
              <Field label="Custom tone" htmlFor="c-custom-tone" className="col-span-2">
                <Input
                  id="c-custom-tone"
                  className="h-10"
                  value={customTone}
                  onChange={(e) => setCustomTone(e.target.value)}
                  placeholder="Calm, expert, concise, and low-pressure"
                />
              </Field>
            )}

            <Field label="Email subject template" htmlFor="c-subject-template" className="col-span-2">
              <Input
                id="c-subject-template"
                className="h-10"
                value={emailSubjectTemplate}
                onChange={(e) => setEmailSubjectTemplate(e.target.value)}
                placeholder="Quick idea for {{companyName}}"
              />
            </Field>

            <Field
              label="Email body template"
              htmlFor="c-body-template"
              hint="Available tokens: {{companyName}}, {{industry}}, {{location}}, {{city}}, {{state}}, {{website}}, {{senderName}}."
              className="col-span-2"
            >
              <Textarea
                id="c-body-template"
                className="min-h-28"
                value={emailBodyTemplate}
                onChange={(e) => setEmailBodyTemplate(e.target.value)}
                placeholder={"Hi {{companyName}},\n\nI noticed your site and had a quick idea.\n\nBest,\n{{senderName}}"}
              />
            </Field>
          </div>
        </section>
      </form>
    </Modal>
  );
}
