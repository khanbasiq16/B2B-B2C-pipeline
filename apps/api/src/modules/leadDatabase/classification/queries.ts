import { expandQueries, type ExpansionInput } from "../keyword/queryExpansion";
import { categoriesNamedIn, taxonomyFor, TARGET_CATEGORIES, type IndustryTaxonomy, type TargetCategory } from "./taxonomy";
import { DEFAULT_QUALIFICATION } from "./qualification";

/**
 * Search phrasings for a job. Industries with a hand-written taxonomy get
 * specific, business-type-aware queries ("residential roofing contractor
 * Arkansas", "roofing supply company USA"); other industries keep the
 * keyword-expansion queries.
 */

/** Populous US states used to spread a country-wide US search (only when the job names no state or city). */
const US_STATE_SPREAD = ["Texas", "Florida", "California", "Georgia", "North Carolina"];

const DEMONYM: Record<string, string> = {
  US: "American", GB: "British", CA: "Canadian", AU: "Australian", PK: "Pakistani", IN: "Indian", DE: "German", FR: "French",
  IT: "Italian", ES: "Spanish", NL: "Dutch", CN: "Chinese", JP: "Japanese", TR: "Turkish", BR: "Brazilian", MX: "Mexican",
  AE: "Emirati", IE: "Irish", NZ: "New Zealand", ZA: "South African",
};

function countryWord(code?: string | null, name?: string | null): string {
  const c = (code ?? "").toUpperCase();
  if (c === "US") return "USA";
  if (c === "GB") return "UK";
  return name ?? code ?? "";
}

function dedupe(list: string[], max: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const q of list) {
    const clean = q.replace(/\s+/g, " ").trim();
    if (clean && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      out.push(clean);
    }
    if (out.length >= max) break;
  }
  return out;
}

/** Business types to search for: the job's choice, else the types its words name, else the default set. */
export function wantedTypes(job: { keywords: string[]; category?: string | null; industry?: string | null }, chosen?: TargetCategory[] | null): TargetCategory[] {
  if (chosen && chosen.length) return chosen;
  return DEFAULT_QUALIFICATION.businessTypes;
}

/** Orders categories so the ones the user's own words name come first. */
function ordered(types: TargetCategory[], job: { keywords: string[]; category?: string | null }, tax: IndustryTaxonomy): TargetCategory[] {
  const named = categoriesNamedIn([...job.keywords, job.category ?? ""], tax);
  return [...types].sort((a, b) => Number(named.includes(b)) - Number(named.includes(a)) || TARGET_CATEGORIES.indexOf(a) - TARGET_CATEGORIES.indexOf(b));
}

/** Web-search phrasings (Brave and similar providers). */
export function webSearchQueries(input: ExpansionInput & { businessTypes?: TargetCategory[] | null }, max = 12): string[] {
  const tax = taxonomyFor(input);
  if (tax.id.startsWith("generic:")) return expandQueries(input, max).queries;
  const country = countryWord(input.countryCode, input.countryName);
  const where = [input.place, country].filter(Boolean).join(", ");
  const types = ordered(wantedTypes(input, input.businessTypes), input, tax);
  const out: string[] = [];
  // The user's own phrasing first.
  for (const k of input.keywords.slice(0, 2)) out.push(`${k} ${where}`);
  // Interleave categories so a capped list still covers every wanted type.
  const lists = types.map((t) => tax.queries[t].map((q) => q.replace("{where}", where)));
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (l[i]) out.push(l[i]);
  // Country-wide US search: spread over large states, where most contractors list a state in their address.
  if (!input.place && (input.countryCode ?? "").toUpperCase() === "US" && types.includes("CONTRACTOR")) {
    const head = tax.categoryLabels.CONTRACTOR.toLowerCase();
    for (const st of US_STATE_SPREAD) out.push(`${head}s in ${st}`);
  }
  return dedupe(out, max);
}

/** Encyclopedia (Wikipedia) phrasings: short, company-shaped, restricted to company articles where possible. */
export function knowledgeSearchQueries(input: ExpansionInput & { businessTypes?: TargetCategory[] | null }, max = 12): string[] {
  const tax = taxonomyFor(input);
  const cc = (input.countryCode ?? "").toUpperCase();
  const dem = DEMONYM[cc] ?? input.countryName ?? "";
  if (tax.id.startsWith("generic:")) {
    // Unchanged keyword-expansion phrasings (verified on "Leather Jacket Manufacturers USA").
    const e = expandQueries({ ...input, place: null }, max);
    const extra: string[] = [];
    for (const p of e.products.slice(0, 2)) {
      extra.push(`${p} brand ${dem}`.trim(), `${p} company ${dem}`.trim());
      const material = p.split(" ").slice(0, -1).join(" ");
      for (const r of e.related.slice(0, 1)) extra.push(`${material} ${r} company ${dem}`.replace(/\s+/g, " ").trim());
      for (const t of e.businessTypes.slice(0, 1)) extra.push(`${p} ${t} ${dem}`.trim());
    }
    return dedupe([...e.queries.slice(0, 4), ...extra, ...e.queries.slice(4)], max);
  }
  const types = ordered(wantedTypes(input, input.businessTypes), input, tax);
  const out: string[] = [];
  const lists = types.map((t) => tax.knowledgeQueries[t]);
  // Company articles carry the company infobox; searching inside them keeps out cities, stadiums and hotels.
  for (let i = 0; lists.some((l) => i < l.length); i++) {
    for (const l of lists) {
      if (!l[i]) continue;
      out.push(`${l[i]} ${dem} hastemplate:"Infobox company"`.replace(/\s+/g, " "));
      out.push(`${l[i]} ${dem}`.trim());
    }
  }
  if (input.place) out.unshift(`${tax.label.toLowerCase()} company ${input.place} hastemplate:"Infobox company"`);
  return dedupe(out, max);
}
