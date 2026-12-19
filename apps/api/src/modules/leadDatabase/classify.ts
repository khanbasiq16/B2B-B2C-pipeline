import { aiService } from "../../ai/service";

export interface BusinessClassification {
  category: string | null;
  businessType: string | null;
  isB2B: boolean | null;
  summary: string | null;
  confidence: number | null;
  model: string | null;
  classifiedAt: string;
}

/**
 * Optional AI classification from the business's own site text. It labels;
 * it never adds contact data. Returns null when the AI is unavailable.
 */
export async function classifyBusiness(input: { companyName: string; siteText: string; description?: string | null }): Promise<BusinessClassification | null> {
  const text = input.siteText.slice(0, 4000);
  if (text.trim().length < 200) return null;
  const { value, meta } = await aiService.generateJson<{ category?: string; businessType?: string; isB2B?: boolean; summary?: string; confidence?: number }>(
    {
      system:
        "Classify a business from its own website text. Use only the text given. Return JSON: " +
        '{"category": short industry category, "businessType": one of manufacturer|wholesaler|distributor|retailer|service provider|agency|other, "isB2B": boolean, "summary": one sentence, "confidence": 0-100}. ' +
        "If the text is not about a business, use null values and confidence 0.",
      messages: [{ role: "user", content: `Business: ${input.companyName}\n${input.description ? `Description: ${input.description}\n` : ""}Website text:\n${text}` }],
      temperature: 0,
      maxTokens: 300,
    },
    { feature: "LEAD_ANALYSIS" }
  );
  if (!value) return null;
  const s = (v: unknown, n: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);
  return {
    category: s(value.category, 80),
    businessType: s(value.businessType, 40),
    isB2B: typeof value.isB2B === "boolean" ? value.isB2B : null,
    summary: s(value.summary, 300),
    confidence: typeof value.confidence === "number" ? Math.max(0, Math.min(100, Math.round(value.confidence))) : null,
    model: meta.model,
    classifiedAt: new Date().toISOString(),
  };
}
