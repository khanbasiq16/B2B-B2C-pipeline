import type { CheerioAPI } from "cheerio";

export interface StructuredBusiness {
  name?: string;
  telephone?: string;
  email?: string;
  address?: { street?: string; city?: string; state?: string; postalCode?: string; country?: string };
  types: string[];
}

export interface PageMetadata {
  title: string | null;
  metaDescription: string | null;
  siteName: string | null;
  structured: StructuredBusiness[];
}

const BUSINESS_TYPE_RE =
  /(Organization|LocalBusiness|Corporation|Store|Restaurant|Contractor|Service|Business|Dentist|Physician|Attorney|LegalService|RoofingContractor|Plumber|Electrician|HVACBusiness|HomeAndConstructionBusiness|ProfessionalService|MedicalBusiness|AutomotiveBusiness)$/;

function asArray<T>(v: T | T[] | undefined | null): T[] {
  if (v == null) return [];
  return Array.isArray(v) ? v : [v];
}

function str(v: unknown): string | undefined {
  if (typeof v === "string" && v.trim()) return v.trim();
  return undefined;
}

function collectNodes(data: unknown, out: Record<string, unknown>[]) {
  for (const node of asArray(data as Record<string, unknown> | Record<string, unknown>[])) {
    if (!node || typeof node !== "object") continue;
    out.push(node);
    if (Array.isArray(node["@graph"])) collectNodes(node["@graph"], out);
  }
}

/** Reads schema.org Organization/LocalBusiness data from JSON-LD blocks. */
export function extractStructuredBusinesses($: CheerioAPI): StructuredBusiness[] {
  const nodes: Record<string, unknown>[] = [];
  $("script[type='application/ld+json']").each((_, el) => {
    try {
      collectNodes(JSON.parse($(el).contents().text()), nodes);
    } catch {
      // Malformed JSON-LD is common; skip the block.
    }
  });

  const out: StructuredBusiness[] = [];
  for (const node of nodes) {
    const types = asArray(node["@type"] as string | string[]).filter((t): t is string => typeof t === "string");
    if (!types.some((t) => BUSINESS_TYPE_RE.test(t))) continue;
    const addr = asArray(node["address"] as Record<string, unknown>)[0] as Record<string, unknown> | undefined;
    const country = addr?.["addressCountry"];
    out.push({
      name: str(node["name"]),
      telephone: str(node["telephone"]),
      email: str(node["email"])?.replace(/^mailto:/i, ""),
      address:
        addr && typeof addr === "object"
          ? {
              street: str(addr["streetAddress"]),
              city: str(addr["addressLocality"]),
              state: str(addr["addressRegion"]),
              postalCode: str(addr["postalCode"]),
              country: str(country) ?? str((country as Record<string, unknown> | undefined)?.["name"]),
            }
          : undefined,
      types,
    });
  }
  return out;
}

/** Every JSON-LD @type on the page (Hotel, GovernmentOrganization, RoofingContractor, …), for classification. */
export function jsonLdTypes($: CheerioAPI): string[] {
  const nodes: Record<string, unknown>[] = [];
  $("script[type='application/ld+json']").each((_, el) => {
    try {
      collectNodes(JSON.parse($(el).contents().text()), nodes);
    } catch {
      // ignore malformed blocks
    }
  });
  const out = new Set<string>();
  for (const n of nodes) for (const t of asArray(n["@type"] as string | string[])) if (typeof t === "string") out.add(t.replace(/^https?:\/\/schema\.org\//, ""));
  return [...out];
}

export function extractMetadata($: CheerioAPI): PageMetadata {
  const meta = (sel: string) => str($(sel).attr("content")) ?? null;
  return {
    title: str($("title").first().text()) ?? null,
    metaDescription: meta("meta[name='description' i]") ?? meta("meta[property='og:description']"),
    siteName: meta("meta[property='og:site_name']") ?? meta("meta[name='application-name' i]"),
    structured: extractStructuredBusinesses($),
  };
}
