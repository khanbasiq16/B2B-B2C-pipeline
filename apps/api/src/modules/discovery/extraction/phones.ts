import type { CheerioAPI } from "cheerio";
import { findPhoneNumbersInText, parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js";
import { visibleText } from "./visibleText";

export interface ExtractedPhone {
  /** E.164, e.g. +12145550123 */
  e164: string;
  /** As written on the page. */
  original: string;
  method: "tel" | "text" | "jsonld";
  /** ISO country of the number, when libphonenumber can tell. */
  country?: string | null;
  /** Country calling code, e.g. "1", "44", "92". */
  callingCode?: string;
}

/**
 * `country` is the default region for numbers written without "+": the
 * campaign crawler uses "US" (its existing behaviour); Lead Database jobs
 * pass the job's country or null. With null, only international (+…) numbers
 * are accepted — a country code is never invented.
 */
function parse(raw: string, country: CountryCode | null) {
  const parsed = country ? parsePhoneNumberFromString(raw, country) : parsePhoneNumberFromString(raw);
  return parsed && parsed.isValid() ? parsed : null;
}

function add(found: Map<string, ExtractedPhone>, original: string, method: ExtractedPhone["method"], country: CountryCode | null) {
  const parsed = parse(original, country);
  if (!parsed) return;
  const e164 = parsed.number;
  if (!found.has(e164)) {
    found.set(e164, { e164, original: original.trim(), method, country: parsed.country ?? null, callingCode: parsed.countryCallingCode });
  }
}

/** Normalizes one phone string to E.164, or null when it isn't a valid number. */
export function normalizePhone(raw: string | null | undefined, country: CountryCode | null = "US"): string | null {
  if (!raw) return null;
  return parse(raw, country)?.number ?? null;
}

/** Full phone details (E.164, country, calling code, validity) for one string. */
export function describePhone(raw: string | null | undefined, country: CountryCode | null) {
  if (!raw?.trim()) return null;
  const parsed = country ? parsePhoneNumberFromString(raw, country) : parsePhoneNumberFromString(raw);
  if (!parsed) return { original: raw.trim(), e164: null, country: null, callingCode: null, valid: false };
  const valid = parsed.isValid();
  return {
    original: raw.trim(),
    e164: valid ? parsed.number : null,
    country: parsed.country ?? null,
    callingCode: parsed.countryCallingCode ?? null,
    valid,
  };
}

/**
 * Extracts phone numbers from tel: links and visible text. Text matching uses
 * libphonenumber's validation so dates, prices and zip codes aren't picked up.
 */
export function extractPhones($: CheerioAPI, defaultCountry: CountryCode | null = "US"): ExtractedPhone[] {
  const found = new Map<string, ExtractedPhone>();

  $("a[href^='tel:' i]").each((_, el) => {
    const href = ($(el).attr("href") ?? "").replace(/^tel:/i, "");
    try {
      add(found, decodeURIComponent(href), "tel", defaultCountry);
    } catch {
      add(found, href, "tel", defaultCountry);
    }
  });

  // Scripts/styles never hold contact numbers; dropping them avoids matching IDs.
  const text = visibleText($);
  const matches = defaultCountry ? findPhoneNumbersInText(text, defaultCountry) : findPhoneNumbersInText(text);
  for (const match of matches) {
    if (!match.number.isValid()) continue;
    const e164 = match.number.number;
    if (!found.has(e164)) {
      found.set(e164, {
        e164,
        original: text.slice(match.startsAt, match.endsAt).trim(),
        method: "text",
        country: match.number.country ?? null,
        callingCode: match.number.countryCallingCode,
      });
    }
  }

  return [...found.values()];
}
