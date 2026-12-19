import { getCountries, type CountryCode } from "libphonenumber-js";

const ALIASES: Record<string, CountryCode> = {
  usa: "US",
  "u.s.": "US",
  "u.s.a.": "US",
  "united states of america": "US",
  america: "US",
  uk: "GB",
  "u.k.": "GB",
  england: "GB",
  scotland: "GB",
  wales: "GB",
  "great britain": "GB",
  britain: "GB",
  uae: "AE",
  "u.a.e.": "AE",
  emirates: "AE",
  "south korea": "KR",
  korea: "KR",
  russia: "RU",
  "czech republic": "CZ",
  holland: "NL",
};

let byName: Map<string, CountryCode> | null = null;

function nameIndex(): Map<string, CountryCode> {
  if (byName) return byName;
  byName = new Map();
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  for (const code of getCountries()) {
    const name = names.of(code);
    if (name) byName.set(name.toLowerCase(), code);
  }
  return byName;
}

/** ISO 3166-1 alpha-2 code for a country name or code, or null when unknown. Never guesses. */
export function countryCodeFor(input: string | null | undefined): CountryCode | null {
  if (!input) return null;
  const v = input.trim();
  if (/^[A-Za-z]{2}$/.test(v) && (getCountries() as string[]).includes(v.toUpperCase())) return v.toUpperCase() as CountryCode;
  const lower = v.toLowerCase();
  return ALIASES[lower] ?? nameIndex().get(lower) ?? null;
}

export function countryNameFor(code: string | null | undefined): string | null {
  if (!code) return null;
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code.toUpperCase()) ?? null;
  } catch {
    return null;
  }
}
