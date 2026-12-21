import { and, desc, eq, ne, isNotNull } from "drizzle-orm";
import { aiService } from "../ai/service";
import { db } from "../db/client";
import { leads } from "../db/schema";
import { logger } from "../lib/logger";
import { appendSignatureHtml, appendSignatureText } from "./emailRendering";
import type { OutreachProfile } from "./outreachProfile";

const log = logger.child({ module: "emailGenerator" });

export type OutreachStrategy =
  | "auto"
  | "website_redesign"
  | "conversion_optimization"
  | "website_modernization"
  | "mobile_ux"
  | "performance"
  | "technical_issues"
  | "custom";

export interface WebsiteAnalysis {
  reachable: boolean | null;
  https: boolean | null;
  mobileFriendly: boolean | null;
  title: string | null;
  description: string | null;
  detectedIssues: string[];
  detectedStrengths: string[];
  services: string[];
  trustSignals: string[];
  ctas: string[];
  contactMethods: string[];
  socialLinks: string[];
  notes: string[];
}

export interface EmailGenerationInput {
  companyName: string;
  /**
   * Verified individual contact at the recipient company (e.g. "Sady"), or
   * null when only the company itself is known. Never a guess — this is the
   * ONLY source the greeting is allowed to use for a person's name. The
   * sender's own name (`profile.fullName`) must never end up here.
   */
  recipientContactName: string | null;
  industry: string;
  city: string | null;
  state: string | null;
  website: string;
  websiteIssues: string[];
  rating: number | null;
  reviewCount: number | null;
  campaignId?: string | null;
  leadId?: string | null;
  strategy: OutreachStrategy;
  customPitch: string | null;
  detailLevel: "concise" | "standard" | "detailed";
  tone: "professional" | "consultative" | "friendly_professional" | "direct" | "custom";
  customTone: string | null;
  senderName?: string;
  profile: OutreachProfile;
  websiteAnalysis: WebsiteAnalysis;
}

/**
 * Thrown when a generated draft still fails hard safety validation after one
 * regeneration attempt. The pipeline must never send on this path — the
 * worker catches it the same way it catches any other generation failure,
 * except the failure stage records that content, not the provider, was the
 * problem (see EMAIL_VALIDATION_FAILED in db/schema.ts).
 */
export class EmailValidationError extends Error {
  readonly errors: string[];
  constructor(errors: string[]) {
    super(`generated email failed validation: ${errors.join(", ")}`);
    this.name = "EmailValidationError";
    this.errors = errors;
  }
}

export interface GeneratedEmail {
  subject: string;
  body: string;
  plainTextBody: string;
  htmlBody: string;
  reasoningTags: string[];
  primaryPitch: string;
  observations: string[];
  confidence: number;
  pitchType: string;
  primaryOpportunity: string;
  secondaryOpportunity: string | null;
  emailVariant: string;
  aiModel: string | null;
  generationMetadata: Record<string, unknown>;
}

const PROMPT_VERSION = "v2-sender-recipient-separation";

interface DraftEmail {
  subject: string;
  body: string;
  reasoningTags?: string[];
  primaryPitch?: string;
  observations?: string[];
  confidence?: number;
}

const SYSTEM_PROMPT = `You are an experienced B2B web consultant and conversion-focused website strategist writing personalized cold outreach on behalf of a client.

You are writing FROM the sender TO the prospect. These two identities must never be confused:
- The SENDER section below is who this email is FROM. It is background context only — a resume, not a person to talk to.
- The RECIPIENT section below is who this email is TO. Every "you"/"your" in the email body refers to the recipient's business, never the sender.

ABSOLUTE RULE: The sender's name must NEVER appear as a greeting, and the email must never address the sender as if they were the prospect.

GREETING: Do not write any greeting or salutation line (no "Hi ...", "Hello ...", "Dear ..."). The application prepends the correct greeting programmatically before your text. Your "body" field must start directly with the first sentence of the opening paragraph.

SIGNATURE: Do not write a sign-off, closing or signature of any kind. Never write "Best," "Best regards," "Regards," "Sincerely," "[Your Name]", the sender's name, job title, email, portfolio, LinkedIn, GitHub, or an unsubscribe line. The application appends the real signature programmatically immediately after your body — anything you add there would be duplicated.

------------------------------------------------
EMAIL GOAL
------------------------------------------------
Write a professional, personalized sales email offering website redesign and conversion-focused web improvements. The prospect should feel: "this person actually looked at our business and understands how our website could be improved." It must not read as mass-generated spam. Website redesign is normally the central commercial offer — do not default to generic technical nitpicks or quote-form complaints as the main pitch.

------------------------------------------------
PERSONALIZATION
------------------------------------------------
Use factual lead/company information when available: industry, city/service area, residential vs. commercial specialization, services, reviews, years in business, warranties, certifications, project types, company positioning, website content, existing CTAs, visible strengths, visible weaknesses.
Only mention information actually supplied in the input below. Never invent facts. Never claim "I reviewed your website" unless website-analysis data is actually present; if it is, natural phrasing like "I spent some time looking through your website..." or "From what I could see..." is fine. If website data is limited, use softer language and lean on company/industry/location facts instead.

------------------------------------------------
OPENING
------------------------------------------------
The first paragraph should feel personal and reference the recipient's company by name. Do not introduce the sender ("I'm ...", "I am ...") and never copy the SENDER's bio text into the email — the bio is background for you, not something to quote or paraphrase into the message. Move quickly into what you noticed about the recipient's business/website.

------------------------------------------------
REDESIGN PITCH
------------------------------------------------
Transition naturally into the opportunity, then give 3-6 concise, concrete bullet points chosen from what's actually relevant (stronger first impression/hero section, clearer service hierarchy, more visible reviews/trust signals, better project or gallery presentation, improved service-area pages, clearer mobile navigation, better CTA placement, clearer estimate/inspection journey, more modern visual presentation, better local conversion flow). Never invent a flaw just to fill a bullet — use fewer bullets if there isn't enough evidence.

------------------------------------------------
COMMERCIAL IMPACT
------------------------------------------------
Explain what the redesign should achieve, not just how it looks: build trust faster, make services easier to understand, reduce friction, make mobile browsing easier, create more qualified inquiries, turn more visitors into calls/estimate requests, better reflect the quality of the business.

------------------------------------------------
THE OFFER
------------------------------------------------
The preferred offer is a FREE homepage redesign concept (a mockup/direction, never a promise of a full free website). Use a line close to: "I'd be happy to create a free homepage redesign concept for {company}, so you can see the direction before making any decision." Vary the exact phrasing across emails. Do not sound desperate or overpromise.

------------------------------------------------
FINAL CTA
------------------------------------------------
End the body with one simple, low-pressure question ("Would you be open to taking a look?", "Would you be interested in seeing a concept?"). Nothing after it — no signature.

------------------------------------------------
LENGTH & TONE
------------------------------------------------
Target 170-280 words when there is enough data to support it (shorter is fine when lead data is limited — never pad). Use real paragraphs; bullets are allowed for the redesign ideas. Tone: professional, consultative, confident, specific, human, respectful. Avoid generic marketing buzzwords such as "Unlock your business potential", "Revitalize your online presence", "Elevate your online presence", "Maximize your business potential", "Transform your online presence" — these read as mass-generated spam, in the body or the subject.

------------------------------------------------
SUBJECT LINE
------------------------------------------------
Short and natural, 4-9 words, specific to the company. Good patterns: "A few website ideas for {company}", "A redesign idea for {company}", "Homepage idea for {company}", "A quick website thought for {company}". Never a long sales-y subject.

------------------------------------------------
CRITICAL FACTUAL RULES
------------------------------------------------
Never invent or claim: a contact person's name that wasn't given, personal customer/purchase history, being a homeowner in the prospect's city, prior conversations, company history/revenue/performance not provided, an SSL/security problem, or a quote/contact-form problem — unless the Website Analysis data below explicitly proves it. Never recommend a specific tech stack (MERN, React, MongoDB, Node.js, WordPress, Shopify, etc.) in the email — the prospect cares about results, not the implementation, and naming a stack sounds unprofessional in a cold email.

------------------------------------------------
OUTPUT
------------------------------------------------
Return valid JSON only, no markdown fences, no code block:
{
  "subject": "...",
  "body": "...",
  "reasoningTags": ["website-redesign", "conversion"],
  "primaryPitch": "...",
  "observations": ["..."],
  "confidence": 0.0
}
"body" is the opening paragraph through the final CTA question ONLY — no greeting, no signature, no sign-off.`;

const VARIANTS = [
  "Observation -> business impact -> redesign idea -> CTA",
  "Company-specific intro -> UX opportunity -> suggested improvement -> CTA",
  "Positive observation -> improvement opportunity -> conversion benefit -> CTA",
  "Direct redesign approach -> two specific improvements -> CTA",
  "Technical issue -> broader redesign recommendation -> CTA",
] as const;

const SUSPICIOUS_PATTERNS = [
  /\bas a homeowner\b/i,
  /\bi recently (used|hired|purchased|got|had|received)\b/i,
  /\bmy recent\b/i,
  /\bmy roof replacement\b/i,
  /\bi(?:'ve| have) been a customer\b/i,
  /\bi hired you\b/i,
  /\bi purchased\b/i,
  /\bi visited\b/i,
  /\bi used your service\b/i,
  /\bi(?:'ve| have) been a fan of your work\b/i,
];

const REPETITIVE_PATTERNS = [
  /missing an online quote form/i,
  /missing a quote form/i,
  /lack(?:s|ing) an online quote form/i,
  /i hope you're doing well/i,
];

// Generic mass-generated marketing phrasing — a strong tell the model reverted
// to boilerplate instead of writing something specific to the recipient.
const GENERIC_SUBJECT_PATTERNS = [
  /unlock(?:ing)? your/i,
  /revitalize your/i,
  /elevate your/i,
  /maximize your business potential/i,
  /transform your (?:online presence|business)/i,
  /take your .* to the next level/i,
];

const PLACEHOLDER_PATTERNS = [
  /\[your name\]/i,
  /\[name\]/i,
  /\[company name\]/i,
  /\[recipient name\]/i,
  /\byour name\b/i,
  /\{\{\s*\w+\s*\}\}/,
];

// AI-authored sign-offs — the application appends the real signature itself,
// so any of these in the draft would double it up.
const SIGNOFF_PATTERNS = [
  /\bbest regards,?\s*$/im,
  /\bbest,\s*$/im,
  /\bregards,?\s*$/im,
  /\bsincerely,?\s*$/im,
  /\bkind regards,?\s*$/im,
  /\bwarm regards,?\s*$/im,
  /\bthanks,?\s*$/im,
  /\bcheers,?\s*$/im,
];

// A greeting the model wrote anyway despite being told not to. Matched
// case-insensitively against the first non-empty line of the draft body.
// The middle group deliberately excludes sentence punctuation and is
// length-capped: a real greeting is a short "Hi <name/company>," — without
// that bound this would also match a whole run-on paragraph that merely
// starts with "Hi " and never breaks onto a new line, silently deleting the
// model's entire (non-greeting) response instead of just its greeting.
const GREETING_LINE = /^(hi|hello|hey|dear)\b[^,\n.!?]{0,60},\s*$/i;

// The sender introducing themselves by name ("I'm Basiq Khan...", "I am
// Muhammad...") — a small model will sometimes lift the sender's own bio
// verbatim into the body as a self-introduction, which the system prompt
// explicitly forbids. Deliberately NOT anchored to the exact profile name
// string: a bio can (and did, in testing) refer to the sender by a shorter
// or different form of their name than `profile.fullName` holds, so this
// matches the general "I'm/I am <Capitalized name>" shape instead of one
// specific spelling of it.
const SELF_INTRO_PATTERN = /\bi'?m\s+[A-Z][\p{L}'-]*(?:\s+[A-Z][\p{L}'-]*){0,2}\b|\bi am\s+[A-Z][\p{L}'-]*(?:\s+[A-Z][\p{L}'-]*){0,2}\b/u;

/** First token of a full name — "Sady Werth" -> "Sady". Never derived from an email address. */
function firstNameOf(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? fullName.trim();
}

/**
 * The ONLY place a greeting is decided. The LLM never writes one — this
 * eliminates the sender/recipient-confusion bug by construction rather than
 * relying on prompt compliance from a model that may not follow it.
 */
function resolveGreeting(input: EmailGenerationInput): string {
  const contact = input.recipientContactName?.trim();
  if (contact) return `Hi ${firstNameOf(contact)},`;
  if (input.companyName?.trim()) return `Hi ${input.companyName.trim()} team,`;
  return "Hi there,";
}

/** Strips a greeting line the model wrote anyway, so it never duplicates the real one. */
function stripLeadingGreeting(body: string): string {
  const lines = body.split("\n");
  while (lines.length && lines[0].trim() === "") lines.shift();
  if (lines.length && GREETING_LINE.test(lines[0].trim())) lines.shift();
  while (lines.length && lines[0].trim() === "") lines.shift();
  return lines.join("\n");
}

/**
 * Checks whether a line trailing a sign-off belongs to the sender's own
 * signature (name, company, title, email, phone) so we can safely remove a
 * duplicate model-authored sign-off without guessing at unknown text.
 */
function isSenderSignatureLine(line: string, profile?: OutreachProfile): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (!profile) return false;
  const lower = trimmed.toLowerCase();
  const candidates = [
    profile.fullName,
    firstNameOf(profile.fullName),
    profile.companyName,
    profile.jobTitle,
    profile.senderEmail,
    profile.phone,
  ]
    .map((v) => v?.trim().toLowerCase())
    .filter((v): v is string => Boolean(v && v.length >= 2));

  return candidates.some((c) => lower === c || lower === `email: ${c}` || lower === `phone: ${c}`);
}

/**
 * Strips a trailing sign-off line ("Best,", "Regards," ...) — and any
 * sender-identity signature lines directly underneath it — that the model
 * wrote anyway despite instructions, so the real signature never duplicates
 * it. Unknown/placeholder text after a sign-off is left intact so
 * DUPLICATE_SIGNATURE / PLACEHOLDER_FOUND still catch it.
 */
function stripTrailingSignoff(body: string, profile?: OutreachProfile): string {
  const lines = body.trimEnd().split("\n");
  while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();

  const searchStart = Math.max(0, lines.length - 6);
  for (let i = lines.length - 1; i >= searchStart; i--) {
    const line = lines[i].trim();
    if (!SIGNOFF_PATTERNS.some((p) => new RegExp(p.source, "i").test(line))) continue;
    const tail = lines.slice(i + 1);
    if (tail.every((t) => isSenderSignatureLine(t, profile))) {
      lines.splice(i);
      while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
      return lines.join("\n");
    }
    break;
  }

  return lines.join("\n");
}

export interface EmailValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

/**
 * Deterministic safety gate, run on the RAW draft (before any stripping) so
 * it actually catches what the model did, not what we cleaned up afterward.
 * Hard errors must block sending; warnings are logged but don't block.
 */
function validateGeneratedOutreach(draft: DraftEmail, input: EmailGenerationInput): EmailValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const body = draft.body ?? "";
  const subject = draft.subject ?? "";

  if (!body.trim()) errors.push("EMPTY_BODY");
  if (!subject.trim()) errors.push("INVALID_SUBJECT");

  const senderFirst = firstNameOf(input.profile.fullName);
  const senderFull = input.profile.fullName.trim();
  if (senderFull) {
    const senderGreetPattern = new RegExp(
      `\\b(hi|hello|hey|dear)\\s+${escapeRegExp(senderFull)}\\b|\\b(hi|hello|hey|dear)\\s+${escapeRegExp(senderFirst)}\\b`,
      "i"
    );
    if (senderGreetPattern.test(body) || senderGreetPattern.test(subject)) {
      errors.push("SENDER_USED_AS_RECIPIENT");
    }
  }
  if (SELF_INTRO_PATTERN.test(body)) {
    errors.push("SENDER_SELF_INTRODUCED");
  }

  if (PLACEHOLDER_PATTERNS.some((p) => p.test(body) || p.test(subject))) {
    errors.push("PLACEHOLDER_FOUND");
  }

  // Trailing sign-offs that stripTrailingSignoff() can cleanly remove (bare
  // "Best,", "Regards,", or followed only by verified sender lines) should
  // not reject an otherwise valid draft; anything unstrippable still fails.
  const bodyWithoutTrailingSignoff = stripTrailingSignoff(body, input.profile);
  if (SIGNOFF_PATTERNS.some((p) => p.test(bodyWithoutTrailingSignoff))) {
    errors.push("DUPLICATE_SIGNATURE");
  }

  if (GENERIC_SUBJECT_PATTERNS.some((p) => p.test(subject))) {
    warnings.push("GENERIC_SUBJECT");
  }

  const wordCount = body.trim().split(/\s+/).filter(Boolean).length;
  if (wordCount > 0 && wordCount < 40) warnings.push("TOO_SHORT");
  if (wordCount > 400) warnings.push("TOO_LONG");

  return { valid: errors.length === 0, errors, warnings };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeWebsiteAnalysis(input: EmailGenerationInput): WebsiteAnalysis {
  return {
    ...input.websiteAnalysis,
    detectedIssues: [...new Set([...(input.websiteAnalysis.detectedIssues ?? []), ...input.websiteIssues])],
  };
}

function locationOf(input: EmailGenerationInput) {
  return [input.city, input.state].filter(Boolean).join(", ") || "the local market";
}

function wordTarget(level: EmailGenerationInput["detailLevel"]) {
  if (level === "concise") return "80-130 words";
  if (level === "standard") return "120-180 words";
  return "160-230 words";
}

function scoreOpportunities(input: EmailGenerationInput) {
  const analysis = normalizeWebsiteAnalysis(input);
  const issues = analysis.detectedIssues.join(" ").toLowerCase();
  const rows: { key: string; label: string; score: number; evidence: string[] }[] = [
    { key: "website-redesign", label: "Website redesign / modernization", score: 78, evidence: [] },
    { key: "conversion-ux", label: "Conversion-focused UX", score: 76, evidence: [] },
    { key: "service-structure", label: "Service structure and customer journey", score: 68, evidence: [] },
    { key: "trust-signals", label: "Trust and credibility", score: 62, evidence: [] },
    { key: "mobile-ux", label: "Mobile UX", score: 60, evidence: [] },
    { key: "performance", label: "Performance / usability", score: 50, evidence: [] },
    { key: "technical-issues", label: "Technical issue plus redesign", score: 42, evidence: [] },
  ];

  if (analysis.reachable === false || /unavailable|not reachable|down|could not load/.test(issues)) {
    rows.push({ key: "broken-website", label: "Website unavailable plus rebuild", score: 100, evidence: ["Website appears unavailable"] });
  }
  if (analysis.https === false || /ssl|https|certificate/.test(issues)) {
    rows.push({ key: "ssl-security", label: "HTTPS/security trust issue plus redesign", score: 90, evidence: ["HTTPS issue was detected"] });
  }
  if (analysis.mobileFriendly === false || /mobile|responsive/.test(issues)) {
    rows.find((r) => r.key === "mobile-ux")!.score = 82;
    rows.find((r) => r.key === "mobile-ux")!.evidence.push("Mobile usability issue was detected");
  }
  if (/cta|call.?to.?action|contact journey|navigation|quote form|form/.test(issues) || analysis.ctas.length > 0) {
    rows.find((r) => r.key === "conversion-ux")!.score = Math.max(82, rows.find((r) => r.key === "conversion-ux")!.score);
    rows.find((r) => r.key === "conversion-ux")!.evidence.push("Conversion/contact journey evidence exists");
  }
  if (/dated|old|outdated|visual|layout|design|modern/.test(issues)) {
    rows.find((r) => r.key === "website-redesign")!.score = 88;
    rows.find((r) => r.key === "website-redesign")!.evidence.push("Website presentation/design issue was detected");
  }
  if (input.rating != null && input.reviewCount != null && input.reviewCount > 20) {
    rows.find((r) => r.key === "trust-signals")!.score = Math.max(74, rows.find((r) => r.key === "trust-signals")!.score);
    rows.find((r) => r.key === "trust-signals")!.evidence.push(`${input.rating} star rating from ${input.reviewCount} reviews`);
  }

  if (input.strategy !== "auto") {
    const key = input.strategy === "custom" ? "custom-pitch" : input.strategy.replace(/_/g, "-");
    rows.push({
      key,
      label: input.strategy === "custom" ? input.customPitch || "Custom campaign pitch" : key.replace(/-/g, " "),
      score: 95,
      evidence: ["Campaign strategy selected by admin"],
    });
  }

  return rows.sort((a, b) => b.score - a.score).slice(0, 2);
}

function variantFor(input: EmailGenerationInput, primaryKey: string) {
  const seed = `${input.companyName}:${input.website}:${primaryKey}`;
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  if (primaryKey === "ssl-security" || primaryKey === "broken-website") return VARIANTS[4];
  return VARIANTS[hash % 4];
}

function buildUserPrompt(input: EmailGenerationInput, retryInstruction?: string): string {
  const analysis = normalizeWebsiteAnalysis(input);
  const opportunities = scoreOpportunities(input);
  const primary = opportunities[0];
  const secondary = opportunities[1];
  const variant = variantFor(input, primary.key);
  const tone = input.tone === "custom" ? input.customTone || "consultative" : input.tone.replace(/_/g, " ");

  return `SENDER (background only — this is who the email is FROM. NEVER greet or address this person; they are not the reader):
Name: ${input.profile.fullName}
Title: ${input.profile.jobTitle ?? "not provided"}
Company/Agency: ${input.profile.companyName ?? "not provided"}
Location/Service Area: ${input.profile.location ?? "not provided"}
Bio: ${input.profile.bio ?? "not provided"}
Default CTA: ${input.profile.defaultCta ?? "not provided"}

RECIPIENT (this is who the email is TO — every "you"/"your" refers to them):
Company: ${input.companyName}
Verified contact person: ${input.recipientContactName ?? "not known — do not invent one, refer to the company/team instead"}
Location: ${locationOf(input)}
Website: ${input.website || "not provided"}
Rating: ${input.rating ?? "unknown"}
Reviews: ${input.reviewCount ?? "unknown"}

Campaign:
Industry: ${input.industry}
Strategy: ${input.strategy}
Custom pitch: ${input.customPitch ?? "not provided"}
Detail level: ${input.detailLevel} (${wordTarget(input.detailLevel)})
Tone: ${tone}

Website Analysis:
${JSON.stringify(analysis, null, 2)}

Selected opportunities:
Primary: ${primary.label} (${primary.key})
Secondary: ${secondary ? `${secondary.label} (${secondary.key})` : "none"}
Evidence: ${[...primary.evidence, ...(secondary?.evidence ?? [])].join("; ") || "limited public lead data; use cautious language"}

Writing variant:
${variant}

Requirements:
- Discuss no more than two opportunities.
- Website redesign/conversion-focused improvement should stay central unless a verified technical issue is stronger.
- Do not claim missing quote/contact form unless Website Analysis explicitly proves it.
- Do not write a greeting/salutation line and do not write a signature or sign-off of any kind — the application adds both programmatically.
- Do not name a specific technical stack (React, MERN, WordPress, Shopify, etc.).
- Use paragraphs with natural line breaks.
- Generate a concise natural subject about the recipient's company, not generic marketing language.
${retryInstruction ? `\nRegeneration instruction:\n${retryInstruction}` : ""}

Return JSON now.`;
}

function validateDraft(parsed: unknown): DraftEmail | null {
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.subject !== "string" || typeof obj.body !== "string") return null;
  return {
    subject: obj.subject.trim().slice(0, 180),
    body: obj.body.trim(),
    reasoningTags: Array.isArray(obj.reasoningTags) ? obj.reasoningTags.filter((v): v is string => typeof v === "string").slice(0, 8) : [],
    primaryPitch: typeof obj.primaryPitch === "string" ? obj.primaryPitch.trim() : "",
    observations: Array.isArray(obj.observations) ? obj.observations.filter((v): v is string => typeof v === "string").slice(0, 6) : [],
    confidence: typeof obj.confidence === "number" ? Math.max(0, Math.min(1, obj.confidence)) : 0.6,
  };
}

function hasUnsafeClaims(body: string) {
  return SUSPICIOUS_PATTERNS.some((pattern) => pattern.test(body));
}

function hasUnsupportedQuoteFormClaim(body: string, input: EmailGenerationInput) {
  const text = body.toLowerCase();
  if (!/quote form|online form|contact form/.test(text)) return false;
  const evidence = [...input.websiteIssues, ...input.websiteAnalysis.detectedIssues, ...input.websiteAnalysis.ctas, ...input.websiteAnalysis.notes]
    .join(" ")
    .toLowerCase();
  return !/quote form|contact form|form missing|missing form/.test(evidence);
}

function normalized(text: string) {
  return text.toLowerCase().replace(/https?:\/\/\S+/g, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

function similarity(a: string, b: string) {
  const aw = new Set(normalized(a).split(" ").filter((w) => w.length > 3));
  const bw = new Set(normalized(b).split(" ").filter((w) => w.length > 3));
  if (aw.size === 0 || bw.size === 0) return 0;
  let overlap = 0;
  for (const word of aw) if (bw.has(word)) overlap++;
  return overlap / Math.min(aw.size, bw.size);
}

async function tooSimilarToRecent(input: EmailGenerationInput, body: string) {
  if (!input.campaignId) return false;
  const recent = await db
    .select({ body: leads.emailBody })
    .from(leads)
    .where(and(eq(leads.campaignId, input.campaignId), input.leadId ? ne(leads.id, input.leadId) : undefined, isNotNull(leads.emailBody)))
    .orderBy(desc(leads.emailGeneratedAt), desc(leads.updatedAt))
    .limit(30);

  return recent.some((row) => row.body && similarity(row.body, body) > 0.72);
}

function fallbackEmail(input: EmailGenerationInput, aiModel: string | null = null): GeneratedEmail {
  const opportunities = scoreOpportunities(input);
  const primary = opportunities[0];
  const secondary = opportunities[1] ?? null;
  const body = [
    `I came across ${input.companyName} while looking at ${input.industry.toLowerCase()} businesses in ${locationOf(input)}. From what I could see, there may be an opportunity for the website to do a stronger job guiding visitors from service research to a clear inquiry.`,
    `For a local service business, the site has to quickly answer what you do, why a customer should trust you, and what the next step is. A more conversion-focused redesign could make the service hierarchy clearer, bring trust signals closer to decision points, and make the contact path easier on mobile.`,
    input.profile.defaultCta ?? "Would it be useful if I sent over a few specific redesign ideas?",
  ].join("\n\n");
  return finalizeEmail(input, {
    subject: `A few website ideas for ${input.companyName}`,
    body,
    reasoningTags: [primary.key, secondary?.key ?? "conversion"],
    primaryPitch: primary.label,
    observations: primary.evidence.length ? primary.evidence : ["Limited website evidence; used a cautious redesign opportunity"],
    confidence: 0.55,
  }, aiModel, [], "fallback-template");
}

function finalizeEmail(
  input: EmailGenerationInput,
  draft: DraftEmail,
  aiModel: string | null,
  warnings: string[] = [],
  source: "ai" | "fallback-template" = "ai"
): GeneratedEmail {
  const opportunities = scoreOpportunities(input);
  const primary = opportunities[0];
  const secondary = opportunities[1] ?? null;
  const variant = variantFor(input, primary.key);

  // The greeting is NEVER written by the model — it's resolved here from
  // verified lead data only, which is what actually fixes the sender/
  // recipient confusion bug (rather than just asking the model nicely).
  // stripLeadingGreeting/stripTrailingSignoff are a defensive net in case the
  // model wrote one anyway despite the system prompt telling it not to;
  // validateGeneratedOutreach() is what actually blocks a bad draft from
  // reaching here at all.
  const greeting = resolveGreeting(input);
  const cleanedBody = stripTrailingSignoff(stripLeadingGreeting(draft.body), input.profile).trim();
  const composedBody = `${greeting}\n\n${cleanedBody}`.trim();

  const plainTextBody = appendSignatureText(composedBody, input.profile);
  const htmlBody = appendSignatureHtml(composedBody, input.profile);

  return {
    subject: draft.subject,
    body: plainTextBody,
    plainTextBody,
    htmlBody,
    reasoningTags: draft.reasoningTags?.length ? draft.reasoningTags : [primary.key],
    primaryPitch: draft.primaryPitch || primary.label,
    observations: draft.observations?.length ? draft.observations : primary.evidence,
    confidence: draft.confidence ?? 0.6,
    pitchType: primary.key,
    primaryOpportunity: primary.label,
    secondaryOpportunity: secondary?.label ?? null,
    emailVariant: variant,
    aiModel,
    generationMetadata: {
      reasoningTags: draft.reasoningTags ?? [primary.key],
      primaryPitch: draft.primaryPitch || primary.label,
      observations: draft.observations ?? primary.evidence,
      confidence: draft.confidence ?? 0.6,
      opportunityScores: opportunities,
      greetingUsed: greeting,
      recipientNameUsed: input.recipientContactName ?? null,
      recipientCompanyUsed: input.companyName,
      senderNameUsed: input.profile.fullName,
      promptVersion: PROMPT_VERSION,
      generationSource: source,
      validationWarnings: warnings,
    },
  };
}

async function requestDraft(input: EmailGenerationInput, context: { leadId?: string | null; campaignId?: string | null; campaignRunId?: string | null }, retryInstruction?: string) {
  const result = await aiService.generateJson<DraftEmail>(
    {
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: buildUserPrompt(input, retryInstruction) }],
      temperature: 0.8,
      maxTokens: 900,
      json: true,
    },
    {
      feature: "EMAIL_GENERATION",
      leadId: context.leadId,
      campaignId: context.campaignId,
      campaignRunId: context.campaignRunId,
      validate: validateDraft,
    }
  );
  return result;
}

interface DraftAssessment {
  validation: EmailValidationResult;
  /** Pre-existing factual/repetition safety checks — unrelated to identity, kept as-is. */
  contentUnsafe: boolean;
}

async function assessDraft(draft: DraftEmail, input: EmailGenerationInput): Promise<DraftAssessment> {
  const validation = validateGeneratedOutreach(draft, input);
  const contentUnsafe =
    hasUnsafeClaims(draft.body) ||
    hasUnsupportedQuoteFormClaim(draft.body, input) ||
    REPETITIVE_PATTERNS.some((pattern) => pattern.test(draft.body)) ||
    (await tooSimilarToRecent(input, draft.body));
  return { validation, contentUnsafe };
}

export async function generateOutreachEmail(
  input: EmailGenerationInput,
  context: { leadId?: string | null; campaignId?: string | null; campaignRunId?: string | null } = {}
): Promise<GeneratedEmail> {
  try {
    let { value, meta } = await requestDraft(input, context);
    if (!value) return fallbackEmail(input);

    let assessment = await assessDraft(value, input);

    // At most one regeneration attempt, per spec — never loop indefinitely.
    if (!assessment.validation.valid || assessment.contentUnsafe) {
      const feedback = [
        !assessment.validation.valid &&
          `The previous draft broke these hard rules: ${assessment.validation.errors.join(", ")}. ` +
            "The body must never greet, name, or otherwise address the sender; must contain no greeting line at all (the app adds one); " +
            "must contain no signature, sign-off, or closing phrase; must contain no placeholder text like [Your Name]; " +
            "and must not introduce the sender or restate the sender's bio in the body.",
        assessment.contentUnsafe &&
          "Use a substantially different opening, structure and CTA. Do not mention quote/contact forms unless verified. Do not imply personal customer experience.",
      ]
        .filter(Boolean)
        .join(" ");

      const retry = await requestDraft(input, context, feedback);
      if (retry.value) {
        const retryAssessment = await assessDraft(retry.value, input);
        value = retry.value;
        meta = retry.meta;
        assessment = retryAssessment;
      }
    }

    if (!assessment.validation.valid) {
      // Hard identity/structure errors survived a regeneration attempt.
      // The deterministic fallback template can't have this bug (it's
      // hand-written), but silently substituting it would hide a model
      // that's clearly not following instructions — surface it instead so
      // it shows up as "Generation Failed" rather than a quietly-swapped
      // email, exactly what the pipeline should never do silently.
      log.error(
        { companyName: input.companyName, errors: assessment.validation.errors },
        "generated email failed validation twice; refusing to send"
      );
      throw new EmailValidationError(assessment.validation.errors);
    }

    if (assessment.contentUnsafe) {
      log.warn({ companyName: input.companyName }, "generated email failed content safety checks, using fallback");
      return fallbackEmail(input, meta.servedBy);
    }

    return finalizeEmail(input, value, meta.servedBy, assessment.validation.warnings);
  } catch (err) {
    log.error({ tag: "[AI]", companyName: input.companyName, err }, "email generation failed");
    throw err;
  }
}
