import { getApifyClient, resolveScraperConfig, type ResolvedScraperConfig } from "./scraperConfigs";
import { cleanLeadRecord, type RawLeadRecord } from "../lib/cleaning";

export interface StandardScrapeInput {
  businessType: string;
  location: string;
  country?: string;
  state?: string;
  city?: string;
  limit: number;
  searchTerms?: string[];
}

export interface NormalizedLeadResult {
  raw: Record<string, unknown>;
  record: ReturnType<typeof cleanLeadRecord>;
}

function renderTemplate(value: unknown, input: StandardScrapeInput): unknown {
  const vars: Record<string, unknown> = {
    businessType: input.businessType,
    location: input.location,
    country: input.country ?? "",
    state: input.state ?? "",
    city: input.city ?? "",
    limit: input.limit,
    searchTerms: input.searchTerms ?? [input.businessType],
  };

  if (typeof value === "string") {
    const exact = value.match(/^{{\s*([a-zA-Z0-9_]+)\s*}}$/);
    if (exact) return vars[exact[1]] ?? "";
    return value.replace(/{{\s*([a-zA-Z0-9_]+)\s*}}/g, (_m, key) => String(vars[key] ?? ""));
  }
  if (Array.isArray(value)) return value.map((item) => renderTemplate(item, input));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, renderTemplate(v, input)]));
  }
  return value;
}

function isInstagramProfileScraper(config: ResolvedScraperConfig) {
  const marker = `${config.name} ${config.actorType} ${config.actorId}`.toLowerCase();
  return marker.includes("instagram") && marker.includes("profile");
}

function cleanInstagramUsername(value: string) {
  const withoutUrl = value
    .trim()
    .replace(/^https?:\/\/(www\.)?instagram\.com\//i, "")
    .replace(/^@/, "")
    .split(/[/?#]/)[0];
  const username = withoutUrl.replace(/[^a-zA-Z0-9._]/g, "");
  return username || "instagram";
}

function withActorCompatibilityDefaults(
  config: ResolvedScraperConfig,
  actorInput: Record<string, unknown>,
  input: StandardScrapeInput
) {
  if (!isInstagramProfileScraper(config)) return actorInput;

  const usernames = actorInput.usernames;
  if (Array.isArray(usernames) && usernames.some((item) => typeof item === "string" && item.trim())) {
    return actorInput;
  }

  const sourceNames = input.searchTerms?.length ? input.searchTerms : [input.businessType];
  return {
    ...actorInput,
    usernames: sourceNames.map((item) => cleanInstagramUsername(String(item))),
  };
}

export function buildActorInput(config: ResolvedScraperConfig, input: StandardScrapeInput) {
  const actorInput = renderTemplate(config.inputSchemaJson, input) as Record<string, unknown>;
  return withActorCompatibilityDefaults(config, actorInput, input);
}

function getPath(raw: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce<unknown>((current, part) => {
    if (current == null) return undefined;
    if (Array.isArray(current)) return current[Number(part)];
    return (current as Record<string, unknown>)[part];
  }, raw);
}

function firstString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return firstString(value[0]);
  return undefined;
}

function firstNumber(value: unknown): number | null {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function normalizeActorItem(raw: Record<string, unknown>, config: ResolvedScraperConfig) {
  const mapping = config.outputMappingJson;
  const read = (key: string) => getPath(raw, mapping[key] ?? key);
  const record: RawLeadRecord = {
    companyName: firstString(read("companyName")) ?? firstString((raw as any).title) ?? firstString((raw as any).name),
    // Most actors (Google Maps etc.) never return a real person's name, so
    // this only resolves to something when the scraper config's mapping is
    // explicitly pointed at a field that actually contains one.
    contactName: firstString(read("contactName")),
    website: firstString(read("website")),
    email: firstString(read("email")),
    phone: firstString(read("phone")),
    address: firstString(read("address")),
    city: firstString(read("city")),
    state: firstString(read("state")),
    country: firstString(read("country")),
    category: firstString(read("category")),
    googleMapsUrl: firstString(read("googleMapsUrl")),
    rating: firstNumber(read("rating")),
    reviewCount: firstNumber(read("reviews")),
    linkedin: firstString(read("linkedin")),
    facebook: firstString(read("facebook")),
    instagram: firstString(read("instagram")),
    contactPageUrl: firstString(read("contactPageUrl")),
    permanentlyClosed: Boolean(read("permanentlyClosed")),
    temporarilyClosed: Boolean(read("temporarilyClosed")),
  };
  return cleanLeadRecord(record);
}

export async function startActorRun(config: ResolvedScraperConfig, input: StandardScrapeInput) {
  const client = getApifyClient(config);
  const actorInput = buildActorInput(config, input);
  const run = await client.actor(config.actorId).start(actorInput, { waitForFinish: 0 });
  return { run, actorInput };
}

export async function pollActorRun(config: ResolvedScraperConfig, runId: string) {
  return await getApifyClient(config).run(runId).get();
}

export async function listDatasetItems(config: ResolvedScraperConfig, datasetId: string, offset: number, limit: number) {
  return await getApifyClient(config).dataset(datasetId).listItems({ offset, limit });
}

export async function runScraperTest(config: ResolvedScraperConfig) {
  const client = getApifyClient(config);
  const startedAt = Date.now();
  const sampleSearchTerms = isInstagramProfileScraper(config) ? ["instagram"] : ["Roofing Companies"];
  const actorInput = buildActorInput(config, {
    businessType: sampleSearchTerms[0],
    location: "Houston, Texas",
    state: "Texas",
    city: "Houston",
    country: "USA",
    limit: 3,
    searchTerms: sampleSearchTerms,
  });
  const run = await client.actor(config.actorId).call(actorInput, { timeout: 120, memory: 1024 });
  if (!run?.defaultDatasetId) throw new Error("Dataset empty or unavailable after test run");
  const { items } = await client.dataset(run.defaultDatasetId).listItems({ limit: 3 });
  const samples = items.map((item) => {
    const record = normalizeActorItem(item as Record<string, unknown>, config);
    return {
      companyName: record.record?.companyName ?? "",
      website: record.record?.website ?? "",
      email: record.record?.email ?? "",
      phone: record.record?.phone ?? "",
      location: [record.record?.city, record.record?.state].filter(Boolean).join(", "),
      ok: record.ok,
      reason: record.reason,
    };
  });
  return {
    responseTimeMs: Date.now() - startedAt,
    leadsReturned: items.length,
    fieldsDetected: {
      company: samples.some((s) => Boolean(s.companyName)),
      website: samples.some((s) => Boolean(s.website)),
      email: samples.some((s) => Boolean(s.email)),
      phone: samples.some((s) => Boolean(s.phone)),
      location: samples.some((s) => Boolean(s.location)),
    },
    samples,
  };
}
