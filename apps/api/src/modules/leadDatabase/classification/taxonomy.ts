/**
 * Industry taxonomy: what counts as evidence that a business belongs to an
 * industry, and which kind of business it is inside that industry
 * (contractor, supplier, manufacturer, related). Pure data plus a builder for
 * industries that have no hand-written entry, so the same classifier serves
 * every job. Add an industry by adding an entry to TAXONOMIES.
 */

export type BusinessCategory = "CONTRACTOR" | "SUPPLIER" | "MANUFACTURER" | "RELATED" | "UNRELATED";
export const TARGET_CATEGORIES = ["CONTRACTOR", "SUPPLIER", "MANUFACTURER", "RELATED"] as const;
export type TargetCategory = (typeof TARGET_CATEGORIES)[number];

export interface SubtypeDef {
  id: string;
  label: string;
  category: TargetCategory;
  /** Phrases that point at this subtype. */
  terms: string[];
}

export interface IndustryTaxonomy {
  id: string;
  /** "Roofing". */
  label: string;
  /** Matched against the job's keywords/category/industry to pick this taxonomy. */
  triggers: RegExp;
  /** Strong evidence of the industry (whole-word phrases). */
  core: string[];
  /** Industry words too ambiguous on their own ("roof" is also a stadium roof). */
  supporting: string[];
  /** Neighbouring sectors: not evidence of the industry, but worth crawling to find out. */
  adjacent: string[];
  /** Phrases that contain an industry word but mean something else; removed before matching. */
  falseFriends: string[];
  /** Wikidata industry (P452) labels that confirm the industry. */
  wikidataIndustries: string[];
  /** schema.org @type values that confirm the industry and the business category. */
  schemaTypes: Record<string, TargetCategory>;
  /** Evidence per business category, strongest first. Generic words ("service", "installation") are not here on purpose. */
  categoryTerms: Record<TargetCategory, string[]>;
  /** Phrases a manufacturer/supplier site uses *about* contractors; they are not evidence of being one. */
  contractorProgramTerms: string[];
  subtypes: SubtypeDef[];
  /** Search phrasings per category; "{where}" is replaced by the location. */
  queries: Record<TargetCategory, string[]>;
  /** Short query phrasings for encyclopedic search (Wikipedia), per category. */
  knowledgeQueries: Record<TargetCategory, string[]>;
  categoryLabels: Record<TargetCategory, string>;
}

/** Words that never prove an industry by themselves, whatever the job typed. */
export const GENERIC_WORDS = new Set([
  "commercial", "residential", "repair", "repairs", "replacement", "replacements", "installation", "installations", "install", "service", "services",
  "company", "companies", "contractor", "contractors", "estimate", "estimates", "book", "appointment", "local", "professional", "best", "top", "licensed",
  "insured", "certified", "quality", "affordable", "near", "me", "expert", "experts", "solutions", "group", "inc", "llc", "industrial", "home", "business",
  "new", "custom", "maintenance", "inspection", "inspections", "emergency", "free", "quote", "quotes", "pro", "pros", "specialist", "specialists",
]);

const ROOFING: IndustryTaxonomy = {
  id: "roofing",
  label: "Roofing",
  triggers: /\broof(s|ing|er|ers)?\b|\bshingles?\b|\breroof/i,
  core: [
    "roofing", "roofer", "roofers", "roof repair", "roof repairs", "roof replacement", "roof replacements", "roof installation", "roof inspection", "roof inspections",
    "reroof", "reroofing", "re-roof", "re-roofing", "shingle", "shingles", "roof tile", "roof tiles", "roof coating", "roof coatings", "roofing membrane",
    "single-ply", "tpo roof", "epdm", "metal roof", "metal roofs", "flat roof", "flat roofs", "roof leak", "roof leaks", "new roof", "roof system", "roof systems",
    "roof restoration", "commercial roof", "commercial roofs", "residential roof", "roofing contractor", "roofing contractors", "roofing materials", "roofing products",
  ],
  supporting: ["roof", "roofs", "gutter", "gutters", "skylight", "skylights", "flashing", "soffit", "fascia", "storm damage", "hail damage", "waterproofing"],
  adjacent: [
    "building materials", "building material", "building products", "construction materials", "construction products", "insulation", "siding", "exterior",
    "home improvement", "general contractor", "construction company", "weatherproofing", "envelope", "building envelope", "waterproofing",
  ],
  falseFriends: [
    "red roof", "retractable roof", "roof deck", "rooftop bar", "rooftop", "roof top", "under one roof", "under the same roof", "roof over your head",
    "through the roof", "roof garden", "raise the roof", "roofline", "fiddler on the roof",
  ],
  wikidataIndustries: ["roofing", "roofer"],
  schemaTypes: { RoofingContractor: "CONTRACTOR" },
  categoryTerms: {
    CONTRACTOR: [
      "roofing contractor", "roofing contractors", "roofer", "roofers", "contractor company", "roofing company", "roofing services", "roofing service",
      "roof repair services", "free estimate", "free estimates", "free inspection", "free roof inspection", "licensed and insured", "fully insured",
      "service area", "areas we serve", "areas served", "our crew", "our crews", "insurance claim", "insurance claims", "storm damage", "emergency roof",
      "roof replacement", "roof repair", "schedule an inspection", "schedule your inspection", "financing available",
    ],
    SUPPLIER: [
      "roofing supply", "roofing supplies", "roofing distributor", "roofing distribution", "supply company", "supply co", "wholesale distributor", "distributor",
      "distributors", "distribution", "wholesale", "wholesaler", "branch locations", "find a branch", "branches", "building supply", "building products distribution",
      "dealer", "dealers", "pickup", "in stock",
    ],
    MANUFACTURER: [
      "manufacturer", "manufacturers", "manufactures", "manufacturing", "manufactured", "produces", "production facility", "plants", "plant locations",
      "factory", "product catalog", "technical data", "data sheet", "data sheets", "specifications", "spec sheet", "where to buy", "find a distributor",
      "shingle manufacturer", "product line", "product lines", "warranties", "warranty",
    ],
    RELATED: [
      "association", "trade association", "members", "membership", "software", "app", "platform", "saas", "crm", "estimating software", "consultant",
      "consultants", "consulting", "roof consultant", "equipment", "tools", "training", "certification program", "magazine", "publication",
    ],
  },
  contractorProgramTerms: [
    "find a contractor", "find a roofing contractor", "find a roofer", "find a local contractor", "contractor locator", "for contractors",
    "contractor program", "contractor programs", "certified contractor", "certified contractors", "preferred contractor", "preferred contractors",
    "become a certified", "master elite", "contractor portal", "contractor rewards", "contractor resources", "contractor network",
  ],
  subtypes: [
    { id: "residential_contractor", label: "Residential Roofing Contractor", category: "CONTRACTOR", terms: ["residential roofing", "residential roof", "homeowners", "home roof", "your home"] },
    { id: "commercial_contractor", label: "Commercial Roofing Contractor", category: "CONTRACTOR", terms: ["commercial roofing", "commercial roof", "flat roof", "tpo", "epdm", "industrial roofing", "single-ply"] },
    { id: "repair", label: "Roof Repair Company", category: "CONTRACTOR", terms: ["roof repair", "leak repair", "roof leak", "storm damage", "emergency roof"] },
    { id: "replacement", label: "Roof Replacement Company", category: "CONTRACTOR", terms: ["roof replacement", "reroof", "re-roof", "new roof"] },
    { id: "installation", label: "Roof Installation Company", category: "CONTRACTOR", terms: ["roof installation", "install"] },
    { id: "inspection", label: "Roofing Inspection Service", category: "CONTRACTOR", terms: ["roof inspection", "free inspection"] },
    { id: "material_supplier", label: "Roofing Material Supplier", category: "SUPPLIER", terms: ["roofing supply", "roofing supplies", "building supply"] },
    { id: "distributor", label: "Roofing Distributor", category: "SUPPLIER", terms: ["distributor", "distribution"] },
    { id: "wholesaler", label: "Roofing Wholesaler", category: "SUPPLIER", terms: ["wholesale", "wholesaler"] },
    { id: "shingle_manufacturer", label: "Shingle Manufacturer", category: "MANUFACTURER", terms: ["shingle", "shingles", "asphalt"] },
    { id: "membrane_manufacturer", label: "Roofing Membrane Manufacturer", category: "MANUFACTURER", terms: ["membrane", "single-ply", "tpo", "epdm", "pvc"] },
    { id: "metal_manufacturer", label: "Metal Roofing Manufacturer", category: "MANUFACTURER", terms: ["metal roof", "metal roofing", "steel roof", "standing seam"] },
    { id: "material_brand", label: "Roofing Material Brand", category: "MANUFACTURER", terms: ["roofing products", "roofing materials", "building materials", "roof tile", "roof tiles"] },
    { id: "software", label: "Roofing Software Provider", category: "RELATED", terms: ["software", "app", "saas", "crm", "platform"] },
    { id: "association", label: "Roofing Association", category: "RELATED", terms: ["association", "members", "membership"] },
    { id: "consultant", label: "Roofing Consultant", category: "RELATED", terms: ["consultant", "consultants", "consulting"] },
    { id: "equipment", label: "Roofing Equipment Provider", category: "RELATED", terms: ["equipment", "tools", "hoist", "kettle"] },
  ],
  queries: {
    CONTRACTOR: [
      "residential roofing contractor {where}", "commercial roofing contractor {where}", "roof replacement company {where}", "licensed roofing contractor {where}",
      "roof repair company {where}", "roofing company contact information {where}",
    ],
    SUPPLIER: ["roofing supply company {where}", "roofing materials distributor {where}"],
    MANUFACTURER: ["roofing manufacturer {where}", "roofing shingle manufacturer {where}"],
    RELATED: ["roofing contractors association {where}"],
  },
  knowledgeQueries: {
    CONTRACTOR: ["roofing contractor company", "commercial roofing contractor", "roofing company"],
    SUPPLIER: ["roofing supply company", "roofing distributor"],
    MANUFACTURER: ["roofing manufacturer", "roofing materials manufacturer", "shingle manufacturer"],
    RELATED: ["roofing contractors association"],
  },
  categoryLabels: { CONTRACTOR: "Roofing Contractor", SUPPLIER: "Roofing Supplier", MANUFACTURER: "Roofing Manufacturer", RELATED: "Roofing-related Business" },
};

const PLUMBING: IndustryTaxonomy = {
  id: "plumbing",
  label: "Plumbing",
  triggers: /\bplumb(er|ers|ing)\b/i,
  core: ["plumbing", "plumber", "plumbers", "drain cleaning", "water heater", "water heaters", "sewer line", "pipe repair", "leak detection", "backflow", "repiping", "plumbing fixtures"],
  supporting: ["drain", "drains", "pipe", "pipes", "faucet", "faucets", "toilet", "toilets", "sewer"],
  adjacent: ["hvac", "building products", "building materials", "home improvement", "general contractor", "mechanical contractor"],
  falseFriends: ["plumbing the depths"],
  wikidataIndustries: ["plumbing"],
  schemaTypes: { Plumber: "CONTRACTOR" },
  categoryTerms: {
    CONTRACTOR: ["plumbing contractor", "plumber", "plumbers", "plumbing company", "plumbing services", "free estimate", "licensed and insured", "service area", "areas we serve", "24/7", "emergency plumbing"],
    SUPPLIER: ["plumbing supply", "plumbing supplies", "distributor", "distribution", "wholesale", "branches", "showroom"],
    MANUFACTURER: ["manufacturer", "manufactures", "manufacturing", "product catalog", "specifications", "where to buy", "warranty"],
    RELATED: ["association", "members", "software", "app", "platform", "training"],
  },
  contractorProgramTerms: ["find a plumber", "find a contractor", "for contractors", "contractor program", "pro program"],
  subtypes: [
    { id: "residential", label: "Residential Plumber", category: "CONTRACTOR", terms: ["residential plumbing", "homeowners", "your home"] },
    { id: "commercial", label: "Commercial Plumbing Contractor", category: "CONTRACTOR", terms: ["commercial plumbing", "commercial"] },
    { id: "supplier", label: "Plumbing Supplier", category: "SUPPLIER", terms: ["plumbing supply", "distributor", "wholesale"] },
    { id: "manufacturer", label: "Plumbing Products Manufacturer", category: "MANUFACTURER", terms: ["manufacturer", "fixtures", "faucets"] },
  ],
  queries: {
    CONTRACTOR: ["licensed plumber {where}", "plumbing company {where}", "commercial plumbing contractor {where}", "emergency plumber {where}"],
    SUPPLIER: ["plumbing supply company {where}"],
    MANUFACTURER: ["plumbing fixtures manufacturer {where}"],
    RELATED: ["plumbing contractors association {where}"],
  },
  knowledgeQueries: { CONTRACTOR: ["plumbing company"], SUPPLIER: ["plumbing supply company"], MANUFACTURER: ["plumbing fixtures manufacturer"], RELATED: ["plumbing association"] },
  categoryLabels: { CONTRACTOR: "Plumbing Contractor", SUPPLIER: "Plumbing Supplier", MANUFACTURER: "Plumbing Manufacturer", RELATED: "Plumbing-related Business" },
};

const HVAC: IndustryTaxonomy = {
  id: "hvac",
  label: "HVAC",
  triggers: /\bhvac\b|\bair condition|\bheating and cooling\b|\bfurnace/i,
  core: ["hvac", "air conditioning", "heating and cooling", "heating and air", "furnace", "furnaces", "heat pump", "heat pumps", "ac repair", "ductwork", "air conditioner", "air conditioners"],
  supporting: ["heating", "cooling", "ventilation", "thermostat", "duct", "ducts", "boiler", "boilers"],
  adjacent: ["plumbing", "electrical", "mechanical contractor", "building products", "home improvement"],
  falseFriends: [],
  wikidataIndustries: ["heating, ventilation, and air conditioning", "hvac"],
  schemaTypes: { HVACBusiness: "CONTRACTOR" },
  categoryTerms: {
    CONTRACTOR: ["hvac contractor", "hvac company", "heating and cooling company", "free estimate", "licensed and insured", "service area", "areas we serve", "tune-up", "emergency service"],
    SUPPLIER: ["hvac supply", "distributor", "distribution", "wholesale", "branches"],
    MANUFACTURER: ["manufacturer", "manufactures", "manufacturing", "product catalog", "specifications", "where to buy", "warranty"],
    RELATED: ["association", "members", "software", "app", "platform", "training"],
  },
  contractorProgramTerms: ["find a dealer", "find a contractor", "for contractors", "dealer program", "contractor program"],
  subtypes: [
    { id: "residential", label: "Residential HVAC Contractor", category: "CONTRACTOR", terms: ["residential", "homeowners", "your home"] },
    { id: "commercial", label: "Commercial HVAC Contractor", category: "CONTRACTOR", terms: ["commercial hvac", "commercial"] },
    { id: "supplier", label: "HVAC Supplier", category: "SUPPLIER", terms: ["hvac supply", "distributor", "wholesale"] },
    { id: "manufacturer", label: "HVAC Equipment Manufacturer", category: "MANUFACTURER", terms: ["manufacturer", "equipment"] },
  ],
  queries: {
    CONTRACTOR: ["hvac contractor {where}", "heating and cooling company {where}", "air conditioning repair company {where}"],
    SUPPLIER: ["hvac supply distributor {where}"],
    MANUFACTURER: ["hvac equipment manufacturer {where}"],
    RELATED: ["hvac contractors association {where}"],
  },
  knowledgeQueries: { CONTRACTOR: ["hvac company"], SUPPLIER: ["hvac distributor"], MANUFACTURER: ["hvac manufacturer"], RELATED: ["hvac association"] },
  categoryLabels: { CONTRACTOR: "HVAC Contractor", SUPPLIER: "HVAC Supplier", MANUFACTURER: "HVAC Manufacturer", RELATED: "HVAC-related Business" },
};

export const TAXONOMIES: IndustryTaxonomy[] = [ROOFING, PLUMBING, HVAC];

const GENERIC_CATEGORY_TERMS: Record<TargetCategory, string[]> = {
  CONTRACTOR: ["contractor", "contractors", "our services", "service area", "areas we serve", "free estimate", "free estimates", "licensed and insured", "book a", "our team", "agency", "clients"],
  SUPPLIER: ["supplier", "suppliers", "supply", "distributor", "distributors", "distribution", "wholesale", "wholesaler", "bulk", "moq", "minimum order", "b2b", "trade account", "dealer"],
  MANUFACTURER: ["manufacturer", "manufacturers", "manufactures", "manufacturing", "factory", "factories", "production", "oem", "odm", "private label", "in-house", "made in", "workshop", "tannery"],
  RELATED: ["association", "members", "membership", "software", "platform", "consulting", "magazine", "publication", "directory"],
};

const BUSINESS_WORD_CATEGORY: Record<string, TargetCategory> = {
  contractor: "CONTRACTOR", contractors: "CONTRACTOR", service: "CONTRACTOR", services: "CONTRACTOR", agency: "CONTRACTOR", agencies: "CONTRACTOR",
  installer: "CONTRACTOR", installers: "CONTRACTOR", repair: "CONTRACTOR",
  supplier: "SUPPLIER", suppliers: "SUPPLIER", distributor: "SUPPLIER", distributors: "SUPPLIER", wholesaler: "SUPPLIER", wholesalers: "SUPPLIER",
  wholesale: "SUPPLIER", vendor: "SUPPLIER", vendors: "SUPPLIER", dealer: "SUPPLIER", dealers: "SUPPLIER",
  manufacturer: "MANUFACTURER", manufacturers: "MANUFACTURER", manufacturing: "MANUFACTURER", maker: "MANUFACTURER", makers: "MANUFACTURER",
  factory: "MANUFACTURER", factories: "MANUFACTURER", producer: "MANUFACTURER", producers: "MANUFACTURER", oem: "MANUFACTURER", brand: "MANUFACTURER", brands: "MANUFACTURER",
};

/** Business categories named in the job's own words ("roofing contractor" → CONTRACTOR; "roofer" counts too). */
export function categoriesNamedIn(phrases: string[], tax?: IndustryTaxonomy | null): TargetCategory[] {
  const out = new Set<TargetCategory>();
  for (const p of phrases) {
    for (const w of p.toLowerCase().split(/[^a-z0-9-]+/)) if (BUSINESS_WORD_CATEGORY[w]) out.add(BUSINESS_WORD_CATEGORY[w]);
    if (tax && /\broof(er|ers)\b|\bplumbers?\b/i.test(p)) out.add("CONTRACTOR");
  }
  return [...out];
}

const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s&'-]/gu, " ").split(/\s+/).filter(Boolean);

/**
 * An industry built from the job's own words when no hand-written taxonomy
 * matches: the product phrases become core evidence, generic words
 * ("commercial", "repair", "services") are dropped so they cannot match everything.
 */
export function genericTaxonomy(phrases: string[], label?: string | null): IndustryTaxonomy {
  const core = new Set<string>();
  for (const p of phrases) {
    const content = words(p).filter((w) => !GENERIC_WORDS.has(w) && !BUSINESS_WORD_CATEGORY[w] && w.length > 2 && !["the", "and", "for", "usa", "with"].includes(w));
    if (content.length === 0) continue;
    core.add(content.join(" "));
    // Plural/singular head: "leather jackets" ↔ "leather jacket".
    const last = content[content.length - 1];
    const alt = last.endsWith("s") ? last.slice(0, -1) : `${last}s`;
    core.add([...content.slice(0, -1), alt].join(" "));
  }
  const coreList = [...core].filter(Boolean);
  const head = coreList[0] ?? (label ?? "business").toLowerCase();
  const name = label ?? head.replace(/\b\w/g, (c) => c.toUpperCase());
  return {
    id: `generic:${head}`,
    label: name,
    triggers: /$^/,
    core: coreList,
    supporting: [],
    adjacent: [],
    falseFriends: [],
    wikidataIndustries: coreList,
    schemaTypes: {},
    categoryTerms: GENERIC_CATEGORY_TERMS,
    contractorProgramTerms: ["find a dealer", "find a contractor", "for contractors"],
    subtypes: [],
    queries: {
      CONTRACTOR: [`${head} services {where}`, `${head} company {where}`],
      SUPPLIER: [`${head} suppliers {where}`, `wholesale ${head} {where}`, `${head} distributors {where}`],
      MANUFACTURER: [`${head} manufacturers {where}`, `${head} factory {where}`, `private label ${head} manufacturers`],
      RELATED: [`${head} association {where}`],
    },
    knowledgeQueries: {
      CONTRACTOR: [`${head} company`],
      SUPPLIER: [`${head} supplier`, `${head} distributor`],
      MANUFACTURER: [`${head} manufacturer`, `${head} brand`],
      RELATED: [`${head} association`],
    },
    categoryLabels: { CONTRACTOR: `${name} Service Provider`, SUPPLIER: `${name} Supplier`, MANUFACTURER: `${name} Manufacturer`, RELATED: `${name}-related Business` },
  };
}

/** The taxonomy for a job: a hand-written one when the job's words trigger it, otherwise one built from those words. */
export function taxonomyFor(job: { keywords: string[]; category?: string | null; industry?: string | null }): IndustryTaxonomy {
  const phrases = [...job.keywords, job.category ?? "", job.industry ?? ""].filter(Boolean);
  // Keywords and category say what the user wants; a broad industry ("Home Services") only decides when nothing else does.
  const specific = [...job.keywords, job.category ?? ""].join(" ");
  const hit = TAXONOMIES.find((t) => t.triggers.test(specific)) ?? TAXONOMIES.find((t) => t.triggers.test(phrases.join(" ")));
  if (hit) return hit;
  return genericTaxonomy(job.keywords.length ? job.keywords : phrases, job.category ?? null);
}
