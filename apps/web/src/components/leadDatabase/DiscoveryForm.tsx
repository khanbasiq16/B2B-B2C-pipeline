"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Building2, ChevronRight, Loader2, Pencil, Plus, Rocket, Trash2, X } from "lucide-react";
import { suggestJobName, suggestKeywords } from "@/components/leadDatabase/keywordSuggestions";
import { PageHeader } from "@/components/layout/PageHeader";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/Card";
import { ErrorState } from "@/components/ui/EmptyState";
import { Field, Input, Textarea } from "@/components/ui/Field";
import { SearchableDropdown, type DropdownOption } from "@/components/ui/SearchableDropdown";
import { apiFetch, ApiError } from "@/lib/api";
import type { DiscoveryJob, DiscoverySourceInfo } from "@/types";
import { BUSINESS_CATEGORIES } from "@/components/campaigns/businessData";
import { REGIONS_BY_COUNTRY } from "@/components/campaigns/locationData";

/** Same grouped business types as the campaign form. */
const BUSINESS_OPTIONS: DropdownOption[] = BUSINESS_CATEGORIES.flatMap((cat) => cat.types.map((t) => ({ value: t, label: t, group: cat.group })));
const groupOf = (type: string) => BUSINESS_CATEGORIES.find((c) => c.types.includes(type))?.group ?? "";

/** Flag emoji from an ISO country code (regional indicator letters). */
const flagOf = (code: string) => String.fromCodePoint(...[...code.toUpperCase()].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65));

// ISO 3166-1 alpha-2 codes; names come from the browser's Intl data.
const ISO =
  "AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ CA CD CF CG CH CI CK CL CM CN CO CR CU CV CW CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IM IN IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW".split(" ");

interface LocationRow {
  countryCode: string;
  state: string;
  city: string;
}


type BusinessType = "CONTRACTOR" | "SUPPLIER" | "MANUFACTURER" | "RELATED";
type TypePreset = "ALL" | "CONTRACTORS" | "CONTRACTORS_SUPPLIERS" | "SUPPLIERS_MANUFACTURERS" | "ALL_RELATED";
/** Which kinds of business inside the industry count as leads. */
const TYPE_PRESETS: Record<TypePreset, { label: string; types: BusinessType[] }> = {
  ALL: { label: "All businesses in the industry", types: ["CONTRACTOR", "SUPPLIER", "MANUFACTURER"] },
  CONTRACTORS: { label: "Contractors / service providers only", types: ["CONTRACTOR"] },
  CONTRACTORS_SUPPLIERS: { label: "Contractors + suppliers", types: ["CONTRACTOR", "SUPPLIER"] },
  SUPPLIERS_MANUFACTURERS: { label: "Suppliers + manufacturers", types: ["SUPPLIER", "MANUFACTURER"] },
  ALL_RELATED: { label: "All, incl. associations, software, consultants", types: ["CONTRACTOR", "SUPPLIER", "MANUFACTURER", "RELATED"] },
};
interface SearchPlan {
  queries: string[];
  knowledgeQueries?: string[];
  industry?: string;
  industryKnown?: boolean;
  categoryLabels?: Record<BusinessType, string>;
}

type ExtractKey = "extractEmails" | "extractPhones" | "extractBusinessInfo" | "extractSocial" | "discoverContactPages" | "aiClassification";
const EXTRACT_OPTIONS: { key: ExtractKey; label: string; hint: string }[] = [
  { key: "extractEmails", label: "Extract emails", hint: "Only addresses published on the site; validated, never guessed." },
  { key: "extractPhones", label: "Extract phone numbers", hint: "Includes WhatsApp numbers only when the site links to wa.me / WhatsApp." },
  { key: "extractBusinessInfo", label: "Extract business info", hint: "Description and address from the site's own pages." },
  { key: "extractSocial", label: "Extract social profiles", hint: "LinkedIn, Facebook, Instagram… links on the site." },
  { key: "discoverContactPages", label: "Discover contact pages", hint: "Follow internal links to contact / about pages (off = home page only)." },
  { key: "aiClassification", label: "AI business classification", hint: "Labels category and B2B/B2C from site text with your AI provider." },
];

export function DiscoveryForm({ custom = false }: { custom?: boolean }) {
  const router = useRouter();
  const [sources, setSources] = useState<DiscoverySourceInfo[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [industry, setIndustry] = useState("");
  const [category, setCategory] = useState("");
  const [customBusiness, setCustomBusiness] = useState(false);
  const [keywords, setKeywords] = useState<string[]>([]);
  const [keywordDraft, setKeywordDraft] = useState("");
  const [locations, setLocations] = useState<LocationRow[]>([{ countryCode: "", state: "", city: "" }]);
  const [seedUrls, setSeedUrls] = useState("");
  const [target, setTarget] = useState(100);
  const [minScore, setMinScore] = useState(0);
  const [depth, setDepth] = useState(2);
  const [maxPages, setMaxPages] = useState(8);
  const [requireWebsite, setRequireWebsite] = useState(true);
  const [minRelevance, setMinRelevance] = useState(40);
  const [expandLinks, setExpandLinks] = useState(true);
  const [plan, setPlan] = useState<SearchPlan | null>(null);
  const [typePreset, setTypePreset] = useState<TypePreset>("ALL");
  const [minIndustry, setMinIndustry] = useState(60);
  const [strictCountry, setStrictCountry] = useState(false);
  const [name, setName] = useState("");
  const [extract, setExtract] = useState<Record<ExtractKey, boolean>>({
    extractEmails: true,
    extractPhones: true,
    extractBusinessInfo: true,
    extractSocial: true,
    discoverContactPages: true,
    aiClassification: false,
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const countryOptions: DropdownOption[] = useMemo(() => {
    const names = new Intl.DisplayNames(["en"], { type: "region" });
    return ISO.map((c) => ({ value: c, label: names.of(c) ?? c, prefix: flagOf(c) })).sort((a, b) => a.label.localeCompare(b.label));
  }, []);

  useEffect(() => {
    apiFetch<{ sources: DiscoverySourceInfo[] }>("/api/lead-database/sources")
      .then((d) => {
        const usable = d.sources.filter((s) => s.role === "discovery");
        setSources(usable);
        const ok = usable.filter((s) => s.enabled && s.configured && s.id !== "url_list").map((s) => s.id);
        const preferred = ["open_knowledge", "local_index", "brave_search"].filter((id) => ok.includes(id));
        setSelected(preferred.length ? preferred : ok.slice(0, 2));
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Failed to load sources"));
  }, []);

  const keywordSuggestions = useMemo(() => suggestKeywords(category || industry, keywords), [category, industry, keywords]);
  const addKeywords = (raw: string) => {
    const parts = raw.split(",").map((k) => k.trim()).filter(Boolean);
    if (parts.length === 0) return;
    setKeywords((cur) => [...cur, ...parts.filter((p) => !cur.some((c) => c.toLowerCase() === p.toLowerCase()))].slice(0, 20));
    setKeywordDraft("");
  };
  const jobNameSuggestion = useMemo(() => {
    const names = new Map(countryOptions.map((o) => [o.value, o.label]));
    return suggestJobName(
      category || industry,
      locations.map((l) => ({ city: l.city.trim(), state: l.state.trim(), countryName: names.get(l.countryCode) }))
    );
  }, [category, industry, locations, countryOptions]);

  // Search plan preview: the queries the engine will generate (same code as the job).
  const firstCountry = locations.find((l) => l.countryCode)?.countryCode ?? "";
  const firstLoc = locations.find((l) => l.countryCode) ?? locations[0];
  const planKey = JSON.stringify([keywords, keywordDraft, category, industry, firstCountry, firstLoc?.state, firstLoc?.city, typePreset]);
  useEffect(() => {
    const kw = [...keywords, ...keywordDraft.split(",").map((k) => k.trim()).filter(Boolean)];
    if (kw.length === 0 && !category.trim() && !industry.trim()) return setPlan(null);
    const t = setTimeout(() => {
      const country = firstCountry ? new Intl.DisplayNames(["en"], { type: "region" }).of(firstCountry) : null;
      apiFetch<SearchPlan>("/api/lead-database/preview-queries", {
        method: "POST",
        body: JSON.stringify({
          keywords: kw,
          category: category.trim() || null,
          industry: industry.trim() || null,
          countryCode: firstCountry || null,
          country,
          state: firstLoc?.state.trim() || null,
          city: firstLoc?.city.trim() || null,
          businessTypes: TYPE_PRESETS[typePreset].types,
        }),
      })
        .then(setPlan)
        .catch(() => setPlan(null));
    }, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planKey]);

  const toggle = (id: string) => setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  const setLoc = (i: number, patch: Partial<LocationRow>) => setLocations((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (selected.length === 0) return setError("Select at least one source.");
    if (custom && !name.trim()) return setError("Give the crawler a name.");
    if (custom && keywords.length === 0 && !keywordDraft.trim()) return setError("Enter the main keyword (e.g. \"leather jacket manufacturer\").");
    const seeds = seedUrls.split(/[\s,]+/).map((u) => u.trim()).filter(Boolean);
    let chosen = selected;
    if (selected.includes("url_list") && seeds.length === 0) {
      if (selected.length === 1) return setError("Website list needs at least one URL — add websites below, or choose a keyword search source instead.");
      chosen = selected.filter((s) => s !== "url_list"); // ticked without URLs: run the other sources
    }
    setSaving(true);
    try {
      const body = {
        name: name.trim() || jobNameSuggestion || undefined,
        industry: industry.trim() || null,
        category: category.trim() || null,
        keywords: [...keywords, ...keywordDraft.split(",").map((k) => k.trim()).filter(Boolean)],
        locations: locations
          .filter((l) => l.countryCode || l.city.trim() || l.state.trim())
          .map((l) => ({ countryCode: l.countryCode || undefined, state: l.state.trim() || undefined, city: l.city.trim() || undefined })),
        sources: chosen,
        seedUrls: chosen.includes("url_list") ? seeds : [],
        requireWebsite,
        targetLeadCount: target,
        minLeadScore: minScore,
        minRelevance,
        expandLinks,
        maxDepth: depth,
        maxPagesPerDomain: maxPages,
        options: {
          ...(custom ? { ...extract, customCrawler: true } : {}),
          qualification: { businessTypes: TYPE_PRESETS[typePreset].types, minIndustryRelevance: minIndustry, countryRequirement: strictCountry ? "CONFIRMED" : "LIKELY" },
        },
      };
      const { job } = await apiFetch<{ job: DiscoveryJob }>("/api/lead-database/jobs", { method: "POST", body: JSON.stringify(body) });
      router.push(`/discovery/jobs/${job.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to start discovery");
      setSaving(false);
    }
  }

  return (
    <>
      <PageHeader
        title={custom ? "Custom Crawler" : "New Discovery"}
        subtitle={
          custom
            ? "Configure your own crawler: keywords, locations, sources and what to extract. Results go to the Leads Database with the page each contact came from."
            : "Describe the businesses you want. Every source runs independently; websites are crawled for public contacts."
        }
      />
      <form onSubmit={submit} className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-5">
          {error && <ErrorState message={error} />}
          <Card>
            <CardHeader>
              <CardTitle>What to find</CardTitle>
            </CardHeader>
            <CardBody className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2 sm:col-span-2">
                <div className="flex items-center gap-2">
                  <Building2 size={14} className="shrink-0 text-accent" />
                  <span className="text-sm font-semibold text-ink">Business Type</span>
                </div>
                {!customBusiness ? (
                  <>
                    <Field label="Select business type" htmlFor="d-category">
                      <SearchableDropdown
                        id="d-category"
                        placeholder="Search categories…"
                        searchPlaceholder="e.g. Roofing, Dentists, Marketing Agencies…"
                        options={BUSINESS_OPTIONS}
                        value={category}
                        onChange={(v) => {
                          setCategory(v);
                          setIndustry(groupOf(v));
                        }}
                      />
                    </Field>
                    <button
                      type="button"
                      onClick={() => {
                        setCustomBusiness(true);
                        setCategory("");
                      }}
                      className="flex items-center gap-1.5 text-xs text-ink-subtle underline-offset-2 hover:text-ink hover:underline"
                    >
                      <Pencil size={11} /> My business type isn&apos;t listed — enter manually
                    </button>
                  </>
                ) : (
                  <>
                    <Field label="Custom business type" htmlFor="d-custom-category" hint="e.g. Shopify Development Agencies">
                      <Input id="d-custom-category" value={category} onChange={(e) => setCategory(e.target.value)} autoFocus />
                    </Field>
                    <button
                      type="button"
                      onClick={() => {
                        setCustomBusiness(false);
                        setCategory("");
                      }}
                      className="flex items-center gap-1.5 text-xs text-ink-subtle underline-offset-2 hover:text-ink hover:underline"
                    >
                      <ChevronRight size={11} className="-rotate-90" /> Back to categories
                    </button>
                  </>
                )}
              </div>
              <Field label="Industry" htmlFor="d-industry" hint="Filled from the business type; you can change it" className="sm:col-span-2">
                <Input id="d-industry" value={industry} onChange={(e) => setIndustry(e.target.value)} placeholder="e.g. Home Services" />
              </Field>
              <Field
                label={custom ? "Main keyword + additional keywords" : "Keywords"}
                htmlFor="d-keywords"
                hint={custom ? "The first keyword is the main one. Press Enter or comma to add more." : "Press Enter or comma to add. Synonyms widen the search."}
                className="sm:col-span-2"
              >
                <div className="space-y-2">
                  {keywords.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {keywords.map((k) => (
                        <span key={k} className="inline-flex items-center gap-1 rounded-full border border-accent-border bg-accent-soft px-2.5 py-1 text-sm text-ink">
                          {k}
                          <button type="button" aria-label={`Remove ${k}`} className="text-ink-subtle hover:text-ink" onClick={() => setKeywords((cur) => cur.filter((x) => x !== k))}>
                            <X size={12} />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  <Input
                    id="d-keywords"
                    value={keywordDraft}
                    onChange={(e) => (e.target.value.endsWith(",") ? addKeywords(e.target.value) : setKeywordDraft(e.target.value))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addKeywords(keywordDraft);
                      } else if (e.key === "Backspace" && !keywordDraft && keywords.length) {
                        setKeywords((cur) => cur.slice(0, -1));
                      }
                    }}
                    onBlur={() => addKeywords(keywordDraft)}
                    placeholder={keywordSuggestions[0] ? `e.g. ${keywordSuggestions.slice(0, 2).join(", ")}` : "Pick a business type for suggestions"}
                  />
                  {keywordSuggestions.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs text-ink-subtle">Suggestions:</span>
                      {keywordSuggestions.map((k) => (
                        <button
                          key={k}
                          type="button"
                          onClick={() => addKeywords(k)}
                          className="inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-sm text-ink-muted transition-colors hover:border-accent hover:text-ink"
                        >
                          <Plus size={11} /> {k}
                        </button>
                      ))}
                      {keywordSuggestions.length > 1 && (
                        <button type="button" onClick={() => addKeywords(keywordSuggestions.join(","))} className="text-xs text-accent hover:underline">
                          Add all
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </Field>
              <Field
                label={custom ? "Crawler name" : "Job name (optional)"}
                htmlFor="d-name"
                hint={name.trim() ? undefined : `Leave empty to use: ${jobNameSuggestion}`}
                className="sm:col-span-2"
                action={
                  !name.trim() && jobNameSuggestion ? (
                    <button type="button" className="text-xs text-accent hover:underline" onClick={() => setName(jobNameSuggestion)}>
                      Use suggestion
                    </button>
                  ) : undefined
                }
              >
                <Input id="d-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={jobNameSuggestion} />
              </Field>
            </CardBody>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Where</CardTitle>
              <Button type="button" size="sm" variant="ghost" className="ml-auto" onClick={() => setLocations((l) => [...l, { countryCode: "", state: "", city: "" }])} disabled={locations.length >= 20}>
                <Plus size={12} /> Add location
              </Button>
            </CardHeader>
            <CardBody className="space-y-3">
              {locations.map((l, i) => (
                <div key={i} className="grid items-end gap-3 sm:grid-cols-[1.2fr_1fr_1fr_auto]">
                  <Field label="Country" htmlFor={`d-country-${i}`}>
                    <SearchableDropdown id={`d-country-${i}`} placeholder="Any country" searchPlaceholder="Search countries…" options={countryOptions} value={l.countryCode} onChange={(v) => setLoc(i, { countryCode: v, state: "" })} />
                  </Field>
                  <Field label="State / Province" htmlFor={`d-state-${i}`}>
                    {REGIONS_BY_COUNTRY[l.countryCode]?.length ? (
                      <SearchableDropdown
                        id={`d-state-${i}`}
                        placeholder="Any state / province"
                        searchPlaceholder="Search…"
                        options={REGIONS_BY_COUNTRY[l.countryCode].map((r) => ({ value: r.name, label: r.name }))}
                        value={l.state}
                        onChange={(v) => setLoc(i, { state: v })}
                      />
                    ) : (
                      <Input id={`d-state-${i}`} value={l.state} onChange={(e) => setLoc(i, { state: e.target.value })} />
                    )}
                  </Field>
                  <Field label="City" htmlFor={`d-city-${i}`}>
                    <Input id={`d-city-${i}`} value={l.city} onChange={(e) => setLoc(i, { city: e.target.value })} />
                  </Field>
                  <Button type="button" variant="danger-ghost" size="icon" aria-label="Remove location" onClick={() => setLocations((ls) => ls.filter((_, j) => j !== i))} disabled={locations.length === 1}>
                    <Trash2 size={14} />
                  </Button>
                </div>
              ))}
            </CardBody>
          </Card>

          {plan && plan.queries.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Search plan</CardTitle>
                <span className="text-sm text-ink-subtle">
                  Industry: <span className="text-ink-muted">{plan.industry ?? "—"}</span>
                  {plan.industryKnown === false && " (built from your keywords)"}
                </span>
              </CardHeader>
              <CardBody className="space-y-3">
                <p className="text-sm font-medium text-ink">Web search</p>
                <ol className="list-decimal space-y-1 pl-5 text-md text-ink">
                  {plan.queries.map((q) => (
                    <li key={q}>{q}</li>
                  ))}
                </ol>
                {plan.knowledgeQueries && plan.knowledgeQueries.length > 0 && (
                  <>
                    <p className="text-sm font-medium text-ink">Wikipedia + Wikidata (company articles)</p>
                    <ol className="list-decimal space-y-1 pl-5 text-sm text-ink-muted">
                      {plan.knowledgeQueries.slice(0, 6).map((q) => (
                        <li key={q}>{q}</li>
                      ))}
                    </ol>
                  </>
                )}
                <p className="text-sm text-ink-subtle">
                  Every result is classified (industry, business type, country) before it counts as a lead; cities, universities, sports, hotels and retail chains are rejected with a reason.
                </p>
              </CardBody>
            </Card>
          )}

          {selected.includes("url_list") && (
            <Card>
              <CardHeader>
                <CardTitle>Websites to crawl</CardTitle>
              </CardHeader>
              <CardBody>
                <Field label="One website per line" htmlFor="d-seeds" hint="Only sites you may crawl; robots.txt is honoured.">
                  <Textarea id="d-seeds" rows={6} value={seedUrls} onChange={(e) => setSeedUrls(e.target.value)} placeholder={"acme-agency.com\nhttps://www.example-builders.co.uk"} />
                </Field>
              </CardBody>
            </Card>
          )}
        </div>

        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>Sources</CardTitle>
            </CardHeader>
            <ul className="divide-y divide-line">
              {sources.map((s) => {
                const usable = s.enabled && s.configured;
                return (
                  <li key={s.id} className="px-5 py-3">
                    <label className={`flex items-start gap-3 ${usable ? "cursor-pointer" : "opacity-60"}`}>
                      <input type="checkbox" className="mt-1" checked={selected.includes(s.id)} disabled={!usable} onChange={() => toggle(s.id)} />
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center gap-2 font-medium text-ink">
                          {s.name}
                          {!s.liveVerified && <Badge tone="warning">live check pending</Badge>}
                        </span>
                        <span className="block text-sm text-ink-subtle">{usable ? s.rateLimit : (s.unavailableReason ?? "disabled")}</span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Qualification</CardTitle>
            </CardHeader>
            <CardBody className="space-y-3">
              <Field label="Business types" htmlFor="d-types" hint={plan?.categoryLabels ? TYPE_PRESETS[typePreset].types.map((t) => plan.categoryLabels![t]).join(", ") : undefined}>
                <select id="d-types" className="h-9 w-full rounded-md border border-line bg-surface px-3 text-md text-ink" value={typePreset} onChange={(e) => setTypePreset(e.target.value as TypePreset)}>
                  {(Object.keys(TYPE_PRESETS) as TypePreset[]).map((k) => (
                    <option key={k} value={k}>
                      {TYPE_PRESETS[k].label}
                    </option>
                  ))}
                </select>
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Qualify at relevance" htmlFor="d-ind" hint="industry, 0–100">
                  <Input id="d-ind" type="number" min={0} max={100} value={minIndustry} onChange={(e) => setMinIndustry(Number(e.target.value))} />
                </Field>
                <Field label="Reject below" htmlFor="d-rel" hint="0 = filter off">
                  <Input id="d-rel" type="number" min={0} max={100} value={minRelevance} onChange={(e) => setMinRelevance(Number(e.target.value))} />
                </Field>
              </div>
              <label className="flex items-start gap-2 text-md text-ink">
                <input type="checkbox" className="mt-1" checked={strictCountry} onChange={(e) => setStrictCountry(e.target.checked)} />
                <span>
                  Require a confirmed country
                  <span className="block text-sm text-ink-subtle">Company address or HQ. Off: a matching phone or country domain is enough; unknown always goes to review.</span>
                </span>
              </label>
            </CardBody>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Limits</CardTitle>
            </CardHeader>
            <CardBody className="grid grid-cols-2 gap-3">
              <Field label="Target leads" htmlFor="d-target">
                <Input id="d-target" type="number" min={1} max={100000} value={target} onChange={(e) => setTarget(Number(e.target.value))} />
              </Field>
              <Field label="Min lead score" htmlFor="d-min">
                <Input id="d-min" type="number" min={0} max={100} value={minScore} onChange={(e) => setMinScore(Number(e.target.value))} />
              </Field>
              <Field label="Crawl depth" htmlFor="d-depth">
                <Input id="d-depth" type="number" min={0} max={4} value={depth} onChange={(e) => setDepth(Number(e.target.value))} />
              </Field>
              <Field label="Max pages / site" htmlFor="d-pages">
                <Input id="d-pages" type="number" min={1} max={30} value={maxPages} onChange={(e) => setMaxPages(Number(e.target.value))} />
              </Field>
              <label className="col-span-2 flex items-center gap-2 text-md text-ink">
                <input type="checkbox" checked={requireWebsite} onChange={(e) => setRequireWebsite(e.target.checked)} />
                Only businesses with a website
              </label>
              <label className="col-span-2 flex items-start gap-2 text-md text-ink">
                <input type="checkbox" className="mt-1" checked={expandLinks} onChange={(e) => setExpandLinks(e.target.checked)} />
                <span>
                  Follow links to related businesses
                  <span className="block text-sm text-ink-subtle">From qualified sites, one hop, only links that mention your industry.</span>
                </span>
              </label>
            </CardBody>
          </Card>

          {custom && (
            <Card>
              <CardHeader>
                <CardTitle>Extract</CardTitle>
              </CardHeader>
              <CardBody className="space-y-2.5">
                {EXTRACT_OPTIONS.map((o) => (
                  <label key={o.key} className="flex items-start gap-2 text-md text-ink">
                    <input type="checkbox" className="mt-1" checked={extract[o.key]} onChange={(e) => setExtract((x) => ({ ...x, [o.key]: e.target.checked }))} />
                    <span>
                      {o.label}
                      <span className="block text-sm text-ink-subtle">{o.hint}</span>
                    </span>
                  </label>
                ))}
              </CardBody>
            </Card>
          )}

          <Button type="submit" variant="primary" size="lg" className="h-10 w-full justify-center" disabled={saving}>
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Rocket size={14} />}
            {custom ? "Start crawler" : "Start discovery"}
          </Button>
          <p className="text-xs text-ink-subtle">Discovery never sends email. Leads go to the Leads Database for review.</p>
        </div>
      </form>
    </>
  );
}
