import { aiService, type AICallContext } from "../../ai/service";
import type { OutreachProfile } from "../../services/outreachProfile";
import { missingPitchFields } from "../../services/outreachProfile";
import { appendSignatureHtml, appendSignatureText } from "../../services/emailRendering";

export type PitchChannel = "EMAIL" | "WHATSAPP";

/** What we know about the recipient business. Only facts from its own listing/website. */
export interface PitchLead {
  companyName: string;
  website?: string | null;
  category?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  contactName?: string | null;
  /** Description / meta text from the business's own site. */
  description?: string | null;
  /** A short excerpt of the site's visible text. */
  siteExcerpt?: string | null;
  services?: string[];
}

export interface PitchResult {
  subject: string | null;
  body: string;
  /** Email only: body with signature, plain + HTML. */
  plainTextBody?: string;
  htmlBody?: string;
  model: string | null;
  provider: string | null;
  attempts: number;
}

export class ProfileIncompleteError extends Error {
  readonly status = 422;
  constructor(readonly missing: string[]) {
    super(`Complete your AI outreach profile first: ${missing.join(", ")}`);
    this.name = "ProfileIncompleteError";
  }
}

export class PitchValidationError extends Error {
  constructor(readonly problems: string[]) {
    super(`Generated message failed checks: ${problems.join("; ")}`);
    this.name = "PitchValidationError";
  }
}

export const WHATSAPP_MAX_CHARS = 600;
export const WHATSAPP_OPT_OUT_LINE = "Reply STOP if you'd rather not get messages from us.";

/** Phrases that claim a relationship or a conversation that never happened. */
const FAKE_FAMILIARITY = [
  /\bas (we|i) (discussed|spoke|talked|mentioned)\b/i,
  /\bfollowing up on (our|my|the) (call|conversation|chat|meeting|discussion)\b/i,
  /\b(our|my) (last|previous|earlier|recent) (call|conversation|chat|meeting|discussion)\b/i,
  /\b(great|nice|good|lovely) (talking|speaking|chatting|meeting) (to|with) you\b/i,
  /\bnice to meet you\b/i,
  /\bas promised\b/i,
  /\bper our (call|conversation|discussion)\b/i,
  /\byou (asked|requested|inquired) (about|for)\b/i,
  /\bthanks for (your|reaching out|getting in touch|your interest)\b/i,
  /\b(we|i) (met|spoke) (at|last)\b/i,
  /\bmutual (friend|connection)\b/i,
  /\bwe('ve| have) worked (together|with you)\b/i,
];

const PLACEHOLDER = /\[[^\]\n]{2,40}\]|\{\{[^}]*\}\}|<\s*(name|company|first ?name)\s*>/i;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const URL_RE = /\bhttps?:\/\/[^\s)>\]]+|\bwww\.[^\s)>\]]+/gi;

function host(u: string | null | undefined) {
  if (!u) return null;
  try {
    return new URL(/^https?:/i.test(u) ? u : `https://${u}`).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** Checks a generated message for invented familiarity, placeholders and contact details nobody gave us. */
export function validatePitch(channel: PitchChannel, msg: { subject: string | null; body: string }, profile: OutreachProfile, lead: PitchLead): string[] {
  const problems: string[] = [];
  const text = `${msg.subject ?? ""}\n${msg.body}`;
  if (!msg.body.trim()) problems.push("empty body");
  if (channel === "EMAIL" && !msg.subject?.trim()) problems.push("missing subject");
  if (channel === "EMAIL" && (msg.subject?.length ?? 0) > 120) problems.push("subject longer than 120 characters");
  if (channel === "WHATSAPP" && msg.body.length > WHATSAPP_MAX_CHARS) problems.push(`WhatsApp message longer than ${WHATSAPP_MAX_CHARS} characters`);
  for (const re of FAKE_FAMILIARITY) if (re.test(text)) problems.push(`claims a prior relationship ("${text.match(re)?.[0]}")`);
  if (PLACEHOLDER.test(text)) problems.push(`contains a placeholder ("${text.match(PLACEHOLDER)?.[0]}")`);
  const allowedEmails = new Set([profile.senderEmail, profile.replyToEmail].filter(Boolean).map((e) => e!.toLowerCase()));
  for (const e of text.match(EMAIL_RE) ?? []) if (!allowedEmails.has(e.toLowerCase())) problems.push(`mentions an email address that is not in your profile (${e})`);
  const allowedHosts = new Set(
    [profile.companyWebsiteUrl, profile.portfolioUrl, profile.bookingUrl, profile.linkedinUrl, lead.website].map(host).filter((h): h is string => Boolean(h))
  );
  for (const u of text.match(URL_RE) ?? []) {
    const h = host(u.replace(/[.,;:!?]+$/, ""));
    if (h && !allowedHosts.has(h)) problems.push(`links to a site that is not yours or theirs (${h})`);
  }
  return [...new Set(problems)];
}

function lengthHint(channel: PitchChannel, len: string) {
  if (channel === "WHATSAPP") return len === "long" ? "3-4 short sentences (max 500 characters)" : len === "medium" ? "2-3 short sentences (max 400 characters)" : "2 short sentences (max 300 characters)";
  return len === "long" ? "150-200 words" : len === "medium" ? "90-130 words" : "50-90 words";
}

export function buildPitchPrompt(channel: PitchChannel, profile: OutreachProfile, lead: PitchLead, feedback: string[] = []) {
  const p = profile;
  const sender = [
    `Sender name: ${p.fullName}${p.jobTitle ? `, ${p.jobTitle}` : ""}`,
    `Sender company: ${p.companyName}`,
    p.companyWebsiteUrl ? `Sender website: ${p.companyWebsiteUrl}` : null,
    `What we do: ${p.whatWeDo}`,
    `Products / services: ${p.servicesOffered}`,
    p.idealCustomer ? `Ideal customer: ${p.idealCustomer}` : null,
    p.targetIndustries?.length ? `Target industries: ${p.targetIndustries.join(", ")}` : null,
    `Value proposition: ${p.valueProposition}`,
    p.defaultCta ? `Call to action to use: ${p.defaultCta}` : null,
    channel === "WHATSAPP" && p.whatsappIntro ? `How to introduce ourselves on WhatsApp: ${p.whatsappIntro}` : null,
  ].filter(Boolean);
  const recipient = [
    `Business name: ${lead.companyName}`,
    lead.category ? `Category: ${lead.category}` : null,
    [lead.city, lead.state, lead.country].filter(Boolean).length ? `Location: ${[lead.city, lead.state, lead.country].filter(Boolean).join(", ")}` : null,
    lead.website ? `Website: ${lead.website}` : null,
    lead.contactName ? `Contact name: ${lead.contactName}` : null,
    lead.description ? `From their website: ${lead.description.slice(0, 600)}` : null,
    lead.services?.length ? `Services they list: ${lead.services.slice(0, 8).join(", ")}` : null,
    lead.siteExcerpt ? `Website excerpt: ${lead.siteExcerpt.slice(0, 1200)}` : null,
  ].filter(Boolean);

  const system = [
    `You write a first-contact ${channel === "EMAIL" ? "B2B cold email" : "WhatsApp message"} from the sender to a business.`,
    "Rules:",
    "- This is the FIRST contact. Never imply an earlier conversation, meeting, request or relationship.",
    "- Use only facts given below. Do not invent statistics, clients, awards, prices, guarantees or details about the recipient.",
    "- Mention one specific, relevant thing about the recipient business only if it appears in the recipient facts.",
    "- No placeholders like [Name]. If there is no contact name, greet the business/team.",
    "- Do not include any email address, phone number or link except the sender website if one is given.",
    `- Tone: ${p.preferredTone}. Length: ${lengthHint(channel, p.messageLength)}.`,
    channel === "WHATSAPP"
      ? "- WhatsApp: plain text, natural and brief, no subject, no signature block, no markdown, at most one emoji or none. Introduce who you are in the first sentence."
      : "- Email: plain text body without signature (it is added automatically). Subject under 70 characters, specific, no clickbait, no ALL CAPS.",
    'Return JSON only: {"subject": string|null, "body": string}.',
  ].join("\n");

  const user = [
    "SENDER (us):",
    ...sender,
    "",
    "RECIPIENT (them):",
    ...recipient,
    feedback.length ? `\nYour previous draft was rejected because: ${feedback.join("; ")}. Write a new one that fixes this.` : "",
  ].join("\n");
  return { system, user };
}

/**
 * Generates a personalised first-contact message with the configured AI
 * provider (routing + fallback). Refuses to run with an incomplete profile and
 * rejects drafts that invent a relationship or contact details.
 */
export async function generatePitch(
  channel: PitchChannel,
  profile: OutreachProfile,
  lead: PitchLead,
  ctx: Omit<AICallContext, "feature">
): Promise<PitchResult> {
  const missing = missingPitchFields(profile);
  if (missing.length) throw new ProfileIncompleteError(missing);

  let feedback: string[] = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const { system, user } = buildPitchPrompt(channel, profile, lead, feedback);
    const { value, meta } = await aiService.generateJson<{ subject?: string | null; body?: string }>(
      { system, messages: [{ role: "user", content: user }], temperature: 0.6, maxTokens: 700 },
      {
        feature: "EMAIL_GENERATION",
        ...ctx,
        validate: (v) => (v && typeof v === "object" && typeof (v as { body?: unknown }).body === "string" ? (v as { subject?: string | null; body: string }) : null),
      }
    );
    if (!value?.body) {
      feedback = ["the response was not valid JSON with a body"];
      continue;
    }
    let body = value.body.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    const subject = channel === "EMAIL" ? (value.subject ?? "").trim().replace(/^subject:\s*/i, "") || null : null;
    const problems = validatePitch(channel, { subject, body }, profile, lead);
    if (problems.length) {
      feedback = problems;
      continue;
    }
    if (channel === "WHATSAPP") {
      if (!/\bstop\b/i.test(body)) body = `${body}\n\n${WHATSAPP_OPT_OUT_LINE}`;
      return { subject: null, body, model: meta.model, provider: meta.provider, attempts: attempt };
    }
    return {
      subject,
      body,
      plainTextBody: appendSignatureText(body, profile),
      htmlBody: appendSignatureHtml(body, profile),
      model: meta.model,
      provider: meta.provider,
      attempts: attempt,
    };
  }
  throw new PitchValidationError(feedback);
}
