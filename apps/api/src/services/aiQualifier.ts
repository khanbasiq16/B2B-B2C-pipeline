import { aiService } from "../ai/service";
import { AIProviderError } from "../ai/types";
import { logger } from "../lib/logger";
import {
  analyzeHtml,
  extractPageFacts,
  fetchPageForAnalysis,
  findContactPageUrl,
  UNREACHABLE_RESULT,
  type PageFacts,
  type QualificationResult,
} from "./websiteQualifier";

const log = logger.child({ module: "aiQualifier" });

const SYSTEM_PROMPT = `You assess small-business websites on behalf of a web design/development studio
looking for companies whose site is costing them customers.

You are given objective, machine-extracted facts about ONE company's homepage. Judge only what the
facts support.

Hard rules:
- Never invent problems that the facts do not evidence.
- opportunityScore is 1-10, where 10 means "this site is badly hurting their business and they
  clearly need help" and 1 means "the site is already excellent, little opportunity".
- issues must be short, concrete, customer-impacting observations phrased for a non-technical
  business owner (e.g. "No online quote form, so visitors have to phone during office hours").
- Return between 0 and 6 issues. Return an empty array if the site is genuinely good.
- Do not mention that you were given a list of facts, and do not restate the raw field names.
- Output valid JSON only, matching exactly: {"opportunityScore": number, "issues": string[]}.
  No prose outside the JSON, no markdown code fences.`;

function buildUserPrompt(facts: PageFacts): string {
  return `Homepage: ${facts.url}
HTTP status: ${facts.httpStatus}
HTTPS: ${facts.isHttps ? "yes" : "no"}
Load time: ${facts.loadMs === null ? "unknown" : `${facts.loadMs}ms`}
Page title: ${facts.title || "(none)"}
Meta description: ${facts.metaDescription || "(none)"}
H1 headings: ${facts.h1Count}
Mobile viewport tag: ${facts.hasViewportTag ? "yes" : "no"}
Clear call-to-action text: ${facts.hasCallToAction ? "yes" : "no"}
Clickable phone link: ${facts.hasTelLink ? "yes" : "no"}
Clickable email link: ${facts.hasMailtoLink ? "yes" : "no"}
Online contact/quote form: ${facts.hasContactForm ? "yes" : "no"}
Any CSS styling present: ${facts.hasStyling ? "yes" : "no"}
Outdated markup markers (marquee/blink/font tags etc.): ${facts.outdatedMarkersFound ? "yes" : "no"}
Footer copyright year: ${facts.copyrightYear ?? "(none found)"} (current year is ${new Date().getFullYear()})

Visible page text (truncated):
"""
${facts.visibleTextExcerpt}
"""

Score this site's outreach opportunity now as JSON: {"opportunityScore": ..., "issues": [...]}.`;
}

interface RawScore {
  opportunityScore: unknown;
  issues: unknown;
}

/** Validates the model's JSON before it is allowed anywhere near the database. */
function validateScore(value: unknown): { opportunityScore: number; issues: string[] } | null {
  const raw = value as RawScore;
  const score = Number(raw?.opportunityScore);
  if (!Number.isFinite(score)) return null;
  if (!Array.isArray(raw?.issues)) return null;

  const issues = raw.issues
    .filter((i): i is string => typeof i === "string")
    .map((i) => i.trim())
    .filter(Boolean)
    .slice(0, 6);

  return { opportunityScore: Math.max(1, Math.min(10, Math.round(score))), issues };
}

export interface AIQualificationOutcome extends QualificationResult {
  /** Which scorer actually produced the result. */
  scoredBy: "ai" | "heuristic";
  /** Set when AI scoring was attempted and failed — surfaced as AI_ANALYSIS_FAILED. */
  aiError?: { code: string; message: string } | null;
}

/**
 * Scores a company website using the active AI provider, falling back to the
 * offline heuristic scorer if AI is unconfigured or errors.
 *
 * The fallback is deliberate: a dead provider (expired key, no credits) must
 * not halt lead qualification for every campaign. The failure is still reported
 * through `aiError` so the pipeline can record AI_ANALYSIS_FAILED and the
 * dashboard can show the real reason.
 */
export async function qualifyWebsiteWithAI(
  rawUrl: string,
  context: { leadId?: string | null; campaignId?: string | null; campaignRunId?: string | null } = {}
): Promise<AIQualificationOutcome> {
  const page = await fetchPageForAnalysis(rawUrl);
  if (!page) return { ...UNREACHABLE_RESULT, scoredBy: "heuristic", aiError: null };

  const contactPageUrl = findContactPageUrl(page.url, page.html);
  const heuristic = analyzeHtml(page.url, page.status, page.html, page.ms);

  // A page we could not really read gives the model nothing to work with.
  if (page.status >= 400 || page.html.length < 200) {
    return { ...heuristic, scoredBy: "heuristic", aiError: null };
  }

  try {
    const facts = extractPageFacts(page.url, page.status, page.html, page.ms);
    const { value } = await aiService.generateJson(
      {
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: buildUserPrompt(facts) }],
        temperature: 0.3,
        maxTokens: 600,
      },
      {
        feature: "LEAD_QUALIFICATION",
        leadId: context.leadId,
        campaignId: context.campaignId,
        validate: validateScore,
      }
    );

    // A model that answered with unusable JSON is not a usable score — fall
    // back to the heuristic rather than writing junk to the lead.
    if (!value) {
      log.warn({ url: page.url }, "AI returned an unusable score; using heuristic");
      return { ...heuristic, scoredBy: "heuristic", aiError: { code: "AI_INVALID_RESPONSE", message: "AI returned an unusable response" } };
    }

    return {
      opportunityScore: value.opportunityScore,
      issues: value.issues,
      qualified: true,
      discoveredContactPageUrl: contactPageUrl,
      scoredBy: "ai",
      aiError: null,
    };
  } catch (err) {
    const e = err as AIProviderError;
    log.warn(
      { url: page.url, code: e?.code, err },
      "AI qualification failed; falling back to heuristic scoring"
    );
    return {
      ...heuristic,
      discoveredContactPageUrl: contactPageUrl ?? heuristic.discoveredContactPageUrl,
      scoredBy: "heuristic",
      aiError: {
        code: e?.code ?? "AI_PROVIDER_UNAVAILABLE",
        message: e?.providerMessage ?? (err as Error)?.message ?? "AI analysis failed",
      },
    };
  }
}
