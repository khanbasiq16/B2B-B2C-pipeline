/**
 * Keyword suggestions for a business type. Curated synonyms for common types,
 * plus generic variants (singular, "company", "services") for everything else.
 */

const CURATED: { re: RegExp; words: string[] }[] = [
  { re: /roof/i, words: ["roofing contractor", "roofer", "roof repair", "roof replacement", "commercial roofing", "residential roofing"] },
  { re: /hvac|heating|air condition/i, words: ["HVAC contractor", "AC repair", "heating and cooling", "furnace repair", "air conditioning installation"] },
  { re: /plumb/i, words: ["plumber", "plumbing services", "emergency plumber", "drain cleaning", "water heater repair"] },
  { re: /electric/i, words: ["electrician", "electrical contractor", "electrical repair", "commercial electrician"] },
  { re: /general contractor|construction/i, words: ["general contractor", "construction company", "builder", "commercial construction", "home builder"] },
  { re: /remodel|renovat/i, words: ["home remodeling", "kitchen remodeling", "bathroom remodeling", "renovation contractor"] },
  { re: /paint/i, words: ["painting contractor", "house painter", "commercial painting", "interior painting"] },
  { re: /landscap|lawn|garden/i, words: ["landscaping company", "lawn care", "landscape design", "gardening services"] },
  { re: /pest/i, words: ["pest control", "exterminator", "termite control"] },
  { re: /clean/i, words: ["cleaning company", "commercial cleaning", "janitorial services", "house cleaning"] },
  { re: /dent/i, words: ["dentist", "dental clinic", "cosmetic dentist", "family dentistry", "orthodontist"] },
  { re: /chiropract/i, words: ["chiropractor", "chiropractic clinic", "spine care"] },
  { re: /med spa|spa|aesthetic/i, words: ["med spa", "aesthetic clinic", "botox", "laser hair removal"] },
  { re: /law|attorney|lawyer|legal/i, words: ["law firm", "attorney", "lawyer", "legal services", "personal injury lawyer"] },
  { re: /account|bookkeep|tax|cpa/i, words: ["accountant", "CPA firm", "bookkeeping services", "tax preparation"] },
  { re: /real estate|realtor|propert/i, words: ["real estate agency", "realtor", "property management", "real estate broker"] },
  { re: /insurance/i, words: ["insurance agency", "insurance broker", "auto insurance", "business insurance"] },
  { re: /marketing|advertis|seo/i, words: ["digital marketing agency", "SEO agency", "PPC agency", "social media marketing", "advertising agency"] },
  { re: /web|software|app develop|it services|shopify/i, words: ["web development agency", "software company", "app development", "IT services", "Shopify developer"] },
  { re: /restaurant|cafe|food/i, words: ["restaurant", "cafe", "catering", "food delivery"] },
  { re: /hotel|lodging/i, words: ["hotel", "boutique hotel", "bed and breakfast"] },
  { re: /auto|car|mechanic/i, words: ["auto repair shop", "car mechanic", "auto body shop", "car dealership"] },
  { re: /gym|fitness/i, words: ["gym", "fitness center", "personal trainer", "yoga studio"] },
  { re: /salon|hair|barber|beauty/i, words: ["hair salon", "barber shop", "beauty salon", "nail salon"] },
  { re: /veterin|pet/i, words: ["veterinarian", "animal hospital", "pet grooming"] },
  { re: /clothing|apparel|garment|fashion/i, words: ["clothing manufacturer", "garment factory", "apparel brand", "textile manufacturer"] },
  { re: /manufactur|factory/i, words: ["manufacturer", "manufacturing company", "OEM manufacturer", "factory"] },
  { re: /wholesale|supplier|distribut/i, words: ["wholesale supplier", "distributor", "B2B supplier", "bulk supplier"] },
  { re: /logistic|freight|shipping|courier/i, words: ["logistics company", "freight forwarder", "trucking company", "courier service"] },
  { re: /solar/i, words: ["solar installer", "solar panel company", "solar energy contractor"] },
  { re: /pool/i, words: ["pool builder", "pool cleaning", "pool repair"] },
  { re: /school|tutor|educat|training/i, words: ["tutoring center", "training institute", "private school", "coaching center"] },
  { re: /clinic|doctor|medical|health/i, words: ["medical clinic", "doctor's office", "urgent care", "healthcare provider"] },
];

function singular(word: string): string {
  if (/ies$/i.test(word)) return word.replace(/ies$/i, "y");
  if (/(ss|us)$/i.test(word)) return word;
  if (/s$/i.test(word)) return word.slice(0, -1);
  return word;
}

/** Up to `max` keyword suggestions for a business type, excluding ones already chosen. */
export function suggestKeywords(businessType: string, existing: string[], max = 8): string[] {
  const type = businessType.trim();
  if (!type) return [];
  const out: string[] = [];
  for (const c of CURATED) if (c.re.test(type)) out.push(...c.words);
  // Generic variants: "Pool Builders" → "pool builder", "pool builder company", "pool builder services".
  const words = type.toLowerCase().split(/\s+/);
  const last = singular(words[words.length - 1] ?? "");
  const core = [...words.slice(0, -1), last].join(" ").replace(/\s*&\s*/g, " and ");
  const stem = core.replace(/\s+(companies|company|services|service|contractors?|agencies|agency|shops?)$/, "");
  // Generic variants only when the curated list has little to offer.
  out.push(core);
  if (out.length < 5) out.push(`${stem} company`, `${stem} services`);
  const taken = new Set(existing.map((e) => e.toLowerCase()));
  const seen = new Set<string>();
  return out.filter((w) => {
    const k = w.toLowerCase();
    if (taken.has(k) || seen.has(k) || k === type.toLowerCase()) return false;
    seen.add(k);
    return true;
  }).slice(0, max);
}

/** "Roofing Contractors in Dallas, Texas" / "… in 3 locations". */
export function suggestJobName(businessType: string, locations: { city?: string; state?: string; countryName?: string }[]): string {
  const what = businessType.trim() || "Businesses";
  const filled = locations.filter((l) => l.city || l.state || l.countryName);
  if (filled.length === 0) return what;
  if (filled.length > 1) return `${what} in ${filled.length} locations`;
  const l = filled[0];
  return `${what} in ${[l.city, l.state, l.countryName].filter(Boolean).join(", ")}`;
}
