import { countryCodeFor } from "../countries";

/**
 * Evidence-based country decision for one business against the country a job
 * asked for. Separate from industry relevance.
 *
 *   CONFIRMED  a company address (schema.org / postal address on the site) or
 *              the encyclopedic HQ/country puts it there, or two independent
 *              medium signals (phone + domain) agree
 *   LIKELY     one medium signal (a phone number or a country domain)
 *   UNKNOWN    no usable evidence; mentions of the country alone never decide
 *   MISMATCH   address/phone/HQ evidence only for other countries
 *
 * A multi-location company with evidence for the wanted country is not a
 * mismatch just because it also operates elsewhere.
 */

export type CountryStatus = "CONFIRMED" | "LIKELY" | "UNKNOWN" | "MISMATCH";

export interface CountrySignal {
  kind: "structured_address" | "postal_address" | "source_hq" | "phone" | "domain" | "mention";
  country: string;
  detail: string;
}

export interface CountryInput {
  wanted: string | null;
  /** Country codes from the source record (Wikidata P17 country / P159 HQ, a map source's address). */
  sourceCountries?: string[];
  /** Countries of schema.org PostalAddress blocks on the site (codes or names). */
  structuredCountries?: string[];
  /** Countries of postal addresses written on the site (e.g. "Austin, TX 78701" → US). */
  postalCountries?: { country: string; text: string }[];
  /** Countries of phone numbers published on the site. */
  phoneCountries?: string[];
  domain?: string | null;
  /** Visible text for country mentions (weak evidence only). */
  text?: string | null;
}

export interface CountryDecision {
  status: CountryStatus;
  confidence: number;
  wanted: string | null;
  /** Countries with address/phone/HQ evidence. */
  countries: string[];
  signals: CountrySignal[];
  /** One line for logs: "USA — confirmed from company address". */
  summary: string;
}

const CC_TLD: Record<string, string> = {
  uk: "GB", ca: "CA", au: "AU", de: "DE", fr: "FR", it: "IT", es: "ES", nl: "NL", in: "IN", pk: "PK", cn: "CN", ae: "AE", nz: "NZ", ie: "IE",
  za: "ZA", tr: "TR", br: "BR", mx: "MX", jp: "JP", us: "US", ch: "CH", se: "SE", dk: "DK", no: "NO", fi: "FI", pl: "PL", pt: "PT", be: "BE", at: "AT",
};
const US_ONLY_TLD = /(^|\.)(gov|mil)$/;

const MENTIONS: Record<string, RegExp> = {
  US: /\b(usa|u\.s\.a\.?|united states|nationwide across the u\.s\.)\b/gi,
  GB: /\b(united kingdom|england|scotland|wales)\b/gi,
  CA: /\b(canada)\b/gi,
  AU: /\b(australia)\b/gi,
};

const KIND_LABEL: Record<CountrySignal["kind"], string> = {
  structured_address: "company address (schema.org)",
  postal_address: "postal address on the site",
  source_hq: "headquarters/country in the source record",
  phone: "phone number",
  domain: "country domain",
  mention: "mentions",
};

const STRONG = new Set<CountrySignal["kind"]>(["structured_address", "postal_address", "source_hq"]);
const MEDIUM = new Set<CountrySignal["kind"]>(["phone", "domain"]);

export function countryLabel(cc: string | null): string {
  if (!cc) return "unknown";
  return cc === "US" ? "USA" : cc === "GB" ? "UK" : cc;
}

function code(v: string | null | undefined): string | null {
  if (!v) return null;
  return countryCodeFor(v) ?? null;
}

export function decideCountry(x: CountryInput): CountryDecision {
  const signals: CountrySignal[] = [];
  for (const c of x.sourceCountries ?? []) {
    const cc = code(c);
    if (cc) signals.push({ kind: "source_hq", country: cc, detail: "source record" });
  }
  for (const c of x.structuredCountries ?? []) {
    const cc = code(c);
    if (cc) signals.push({ kind: "structured_address", country: cc, detail: `addressCountry ${c}` });
  }
  for (const p of x.postalCountries ?? []) signals.push({ kind: "postal_address", country: p.country, detail: p.text.slice(0, 80) });
  for (const c of x.phoneCountries ?? []) if (c) signals.push({ kind: "phone", country: c.toUpperCase(), detail: "published phone" });
  const domain = (x.domain ?? "").toLowerCase();
  const tld = domain.split(".").pop() ?? "";
  if (US_ONLY_TLD.test(domain)) signals.push({ kind: "domain", country: "US", detail: `.${tld}` });
  else if (CC_TLD[tld]) signals.push({ kind: "domain", country: CC_TLD[tld], detail: `.${tld}` });
  const text = x.text ?? "";
  for (const [cc, re] of Object.entries(MENTIONS)) {
    const n = (text.match(re) ?? []).length;
    if (n > 0) signals.push({ kind: "mention", country: cc, detail: `${n} mention(s)` });
  }

  const wanted = x.wanted?.toUpperCase() ?? null;
  const hard = signals.filter((s) => STRONG.has(s.kind) || MEDIUM.has(s.kind));
  const countries = [...new Set(hard.map((s) => s.country))];
  if (!wanted) {
    return { status: "UNKNOWN", confidence: 0, wanted, countries, signals, summary: countries.length ? `based in ${countries.map(countryLabel).join("/")}` : "country not requested" };
  }
  const forWanted = hard.filter((s) => s.country === wanted);
  const strongFor = forWanted.filter((s) => STRONG.has(s.kind));
  const mediumKinds = new Set(forWanted.filter((s) => MEDIUM.has(s.kind)).map((s) => s.kind));
  const others = countries.filter((c) => c !== wanted);
  const elsewhere = others.length ? ` (also ${others.map(countryLabel).join(", ")})` : "";
  const label = countryLabel(wanted);

  if (strongFor.length > 0) {
    const kinds = [...new Set(strongFor.map((s) => KIND_LABEL[s.kind]))];
    return { status: "CONFIRMED", confidence: Math.min(98, 85 + strongFor.length * 5 + mediumKinds.size * 3), wanted, countries, signals, summary: `${label} — confirmed from ${kinds.join(" and ")}${elsewhere}` };
  }
  if (mediumKinds.size >= 2) {
    return { status: "CONFIRMED", confidence: 85, wanted, countries, signals, summary: `${label} — confirmed from ${[...mediumKinds].map((k) => KIND_LABEL[k]).join(" and ")}${elsewhere}` };
  }
  if (mediumKinds.size === 1) {
    const k = [...mediumKinds][0];
    return { status: "LIKELY", confidence: others.length ? 55 : 70, wanted, countries, signals, summary: `${label} — likely (${KIND_LABEL[k]} only)${elsewhere}` };
  }
  if (others.length > 0) {
    const kinds = [...new Set(hard.map((s) => KIND_LABEL[s.kind]))];
    return { status: "MISMATCH", confidence: hard.some((s) => STRONG.has(s.kind)) ? 90 : 70, wanted, countries, signals, summary: `${others.map(countryLabel).join("/")}, not ${label} (${kinds.join(", ")})` };
  }
  const mention = signals.find((s) => s.kind === "mention" && s.country === wanted);
  return {
    status: "UNKNOWN",
    confidence: mention ? 35 : 20,
    wanted,
    countries,
    signals,
    summary: mention ? `${label} — unconfirmed (site only mentions ${label}; no address or phone)` : "country unknown (no address, phone or HQ evidence)",
  };
}

const US_STATES = "AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC";
const US_ADDRESS = new RegExp(`\\b[A-Z][A-Za-z.' -]{1,30},?\\s(${US_STATES})\\.?\\s\\d{5}(-\\d{4})?\\b`, "g");
const CA_ADDRESS = /\b[A-Z][A-Za-z.' -]{1,30},?\s(AB|BC|MB|NB|NL|NS|NT|NU|ON|PE|QC|SK)\s[A-Z]\d[A-Z]\s?\d[A-Z]\d\b/g;
const UK_ADDRESS = /\b(GIR 0AA|[A-PR-UWYZ][A-HK-Y]?\d[A-Z\d]?\s\d[ABD-HJLNP-UW-Z]{2})\b/g;

/** Postal addresses written in page text, by country (US city/state/ZIP, Canadian and UK postcodes). */
export function postalAddressesIn(text: string, max = 10): { country: string; text: string }[] {
  const out: { country: string; text: string }[] = [];
  for (const [country, re] of [["US", US_ADDRESS], ["CA", CA_ADDRESS], ["GB", UK_ADDRESS]] as const) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      if (out.length >= max) return out;
      if (!out.some((o) => o.text === m[0])) out.push({ country, text: m[0] });
    }
  }
  return out;
}
