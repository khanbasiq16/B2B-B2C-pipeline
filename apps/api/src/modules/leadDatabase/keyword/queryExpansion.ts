/**
 * Turns what the user typed ("Leather Jacket Manufacturers", USA) into a set
 * of search phrasings a buyer would use ("wholesale leather jacket suppliers
 * USA", "leather garment factories USA", "private label leather jacket
 * manufacturers", …) plus the vocabulary the relevance engine checks for.
 * Pure functions, no network.
 */

/** Words that describe the kind of business rather than the product. */
const BUSINESS_TYPE_WORDS: Record<string, string> = {
  manufacturer: "manufacturer", manufacturers: "manufacturer", manufacturing: "manufacturer", maker: "manufacturer", makers: "manufacturer",
  factory: "manufacturer", factories: "manufacturer", producer: "manufacturer", producers: "manufacturer", oem: "manufacturer",
  supplier: "supplier", suppliers: "supplier", vendor: "supplier", vendors: "supplier", sourcing: "supplier",
  wholesaler: "wholesaler", wholesalers: "wholesaler", wholesale: "wholesaler",
  distributor: "distributor", distributors: "distributor", distribution: "distributor",
  exporter: "exporter", exporters: "exporter", importer: "importer", importers: "importer",
  company: "company", companies: "company", firm: "company", firms: "company", brand: "brand", brands: "brand",
  contractor: "contractor", contractors: "contractor", agency: "agency", agencies: "agency",
  services: "services", service: "services", store: "retailer", stores: "retailer", shop: "retailer", shops: "retailer", retailer: "retailer", retailers: "retailer",
};

/** Business types that mean "makes or sells in bulk to other businesses". */
export const B2B_TYPES = new Set(["manufacturer", "supplier", "wholesaler", "distributor", "exporter", "importer"]);

/** Product head noun → broader trade terms used in B2B searches. Extend freely. */
const TRADE_SYNONYMS: Record<string, string[]> = {
  jacket: ["apparel", "garment", "outerwear"], jackets: ["apparel", "garment", "outerwear"],
  shirt: ["apparel", "garment"], shirts: ["apparel", "garment"], "t-shirt": ["apparel", "garment"], "t-shirts": ["apparel", "garment"],
  hoodie: ["apparel", "garment"], hoodies: ["apparel", "garment"], jeans: ["apparel", "denim"], dress: ["apparel", "garment"], dresses: ["apparel", "garment"],
  clothing: ["apparel", "garment"], apparel: ["clothing", "garment"], uniform: ["workwear", "apparel"], uniforms: ["workwear", "apparel"],
  shoe: ["footwear"], shoes: ["footwear"], boots: ["footwear"], sneakers: ["footwear"],
  bag: ["goods", "accessories"], bags: ["goods", "accessories"], wallet: ["goods", "accessories"], wallets: ["goods", "accessories"], belt: ["goods", "accessories"], belts: ["goods", "accessories"],
  furniture: ["furnishings"], chair: ["furniture", "seating"], chairs: ["furniture", "seating"], table: ["furniture"], tables: ["furniture"],
  toy: ["toys", "games"], toys: ["games"], cosmetics: ["beauty products", "skincare"], soap: ["toiletries"], candle: ["home fragrance"], candles: ["home fragrance"],
  packaging: ["boxes", "containers"], box: ["packaging"], boxes: ["packaging"], bottle: ["packaging", "containers"], bottles: ["packaging", "containers"],
  gloves: ["protective equipment", "workwear"], mask: ["protective equipment"], masks: ["protective equipment"],
  parts: ["components"], components: ["parts"], tools: ["hardware", "equipment"], machine: ["machinery", "equipment"], machinery: ["equipment"],
};

const STOP = new Set(["the", "and", "or", "of", "for", "in", "a", "an", "to", "with", "near", "best", "top", "usa", "us", "uk"]);

export interface ExpansionInput {
  keywords: string[];
  category?: string | null;
  industry?: string | null;
  countryName?: string | null;
  countryCode?: string | null;
  /** City/state to put before the country ("Austin, TX"). */
  place?: string | null;
}

export interface ExpandedTerms {
  /** Product/service phrases without business-type words ("leather jacket"). */
  products: string[];
  /** Normalized business types the user asked for ("manufacturer", "supplier"). */
  businessTypes: string[];
  /** Content words of the products, for keyword matching ("leather", "jacket"). */
  terms: string[];
  /** Broader trade words ("apparel", "garment"). */
  related: string[];
  /** Generated search phrasings, most specific first, deduplicated. */
  queries: string[];
}

function words(s: string): string[] {
  return s.toLowerCase().replace(/[^\p{L}\p{N}\s&'-]/gu, " ").split(/\s+/).filter(Boolean);
}

/** "jackets" → "jacket", "factories" → "factory"; light stemming for matching only. */
export function stem(w: string): string {
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(ches|shes|sses|xes)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

function splitPhrase(phrase: string): { product: string; types: string[] } {
  const ws = words(phrase);
  const types: string[] = [];
  const rest: string[] = [];
  for (const w of ws) {
    const t = BUSINESS_TYPE_WORDS[w];
    if (t) types.push(t);
    else if (!STOP.has(w)) rest.push(w);
  }
  return { product: rest.join(" "), types };
}

function countryLabel(name?: string | null, code?: string | null): string {
  if ((code ?? "").toUpperCase() === "US") return "USA";
  if ((code ?? "").toUpperCase() === "GB") return "UK";
  return name ?? code ?? "";
}

export function expandQueries(input: ExpansionInput, max = 12): ExpandedTerms {
  const phrases = [...input.keywords, input.category ?? "", input.industry ?? ""].map((p) => p.trim()).filter(Boolean);
  const products: string[] = [];
  const types = new Set<string>();
  for (const p of phrases) {
    const { product, types: t } = splitPhrase(p);
    t.forEach((x) => types.add(x));
    if (product && !products.includes(product)) products.push(product);
  }
  // Keywords first; category/industry only add a product when nothing else did.
  const mainProducts = products.slice(0, Math.max(1, input.keywords.length || 1));
  const terms = [...new Set(mainProducts.flatMap((p) => words(p)).filter((w) => !STOP.has(w) && w.length > 1).map(stem))];
  const related = [...new Set(mainProducts.flatMap((p) => TRADE_SYNONYMS[words(p).slice(-1)[0] ?? ""] ?? []))];
  const businessTypes = [...types].filter((t) => t !== "company");
  const b2b = businessTypes.some((t) => B2B_TYPES.has(t));
  const where = [input.place, countryLabel(input.countryName, input.countryCode)].filter(Boolean).join(", ");
  const inWhere = where ? ` in ${where}` : "";
  const sfx = where ? ` ${where}` : "";

  const out: string[] = [];
  const push = (q: string) => {
    const clean = q.replace(/\s+/g, " ").trim();
    if (clean && !out.some((o) => o.toLowerCase() === clean.toLowerCase())) out.push(clean);
  };
  for (const original of input.keywords.length ? input.keywords : phrases.slice(0, 1)) push(`${original}${inWhere}`);
  for (const product of mainProducts) {
    const material = words(product).slice(0, -1).join(" ");
    if (b2b || businessTypes.length === 0) {
      push(`${product} manufacturers${inWhere}`);
      push(`wholesale ${product} suppliers${sfx}`);
      for (const r of related.slice(0, 2)) push(`${material ? `${material} ` : ""}${r} ${r === "apparel" ? "suppliers" : "factories"}${sfx}`);
      push(`custom ${product} manufacturers${sfx}`);
      push(`private label ${product} manufacturers`);
      push(`B2B ${product} suppliers${sfx}`);
      push(`${product} distributors${sfx}`);
      push(`${product} factory${sfx}`);
    } else {
      for (const t of businessTypes) push(`${product} ${t === "services" ? "services" : `${t}s`}${inWhere}`);
      push(`${product} companies${inWhere}`);
      push(`professional ${product}${sfx}`);
    }
  }
  return { products: mainProducts, businessTypes, terms, related, queries: out.slice(0, max) };
}
