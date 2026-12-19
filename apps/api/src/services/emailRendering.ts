import { env } from "../lib/env";
import type { OutreachProfile } from "./outreachProfile";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function linkLine(label: string, value: string | null | undefined): string | null {
  const url = safeHttpUrl(value);
  return url ? `${label}: ${url}` : null;
}

function htmlLinkLine(label: string, value: string | null | undefined): string | null {
  const url = safeHttpUrl(value);
  if (!url) return null;
  return `${escapeHtml(label)}: <a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`;
}

export function renderSignatureText(profile: OutreachProfile): string {
  if (profile.signature?.trim()) return profile.signature.trim();

  const lines = [
    "Best,",
    profile.fullName,
    [profile.jobTitle, profile.companyName].filter(Boolean).join(" | "),
    profile.senderEmail ? `Email: ${profile.senderEmail}` : null,
    profile.phone ? `Phone: ${profile.phone}` : null,
    linkLine("Portfolio", profile.portfolioUrl),
    linkLine("Website", profile.companyWebsiteUrl),
    linkLine("LinkedIn", profile.linkedinUrl),
    linkLine("GitHub", profile.githubUrl),
    linkLine("Behance", profile.behanceUrl),
    linkLine("Dribbble", profile.dribbbleUrl),
    linkLine("Book a time", profile.bookingUrl),
  ].filter(Boolean);

  return lines.join("\n");
}

const BULLET_LINE = /^[-*]\s+(.*)$/;
const NUMBERED_LINE = /^\d+[.)]\s+(.*)$/;
const BOLD_INLINE = /\*\*([^*]+)\*\*|__([^_]+)__/g;

/**
 * A model that ignores "no markdown" instructions (small local models
 * especially) still shouldn't leak raw `**bold**` or `1. ` list syntax into
 * a rendered email — escaping alone just shows the asterisks verbatim. This
 * is a deliberately tiny converter: bold emphasis and bullet/numbered lists
 * only, nothing else needs supporting for outreach copy.
 */
function inlineMarkdownToHtml(line: string): string {
  return escapeHtml(line).replace(BOLD_INLINE, (_m, a, b) => `<strong>${a ?? b}</strong>`);
}

/** Strips markdown emphasis/heading syntax for plain-text bodies — bullets and numbering read fine as-is in plain text. */
export function stripLightMarkdown(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const withoutHeading = line.replace(/^#{1,6}\s+/, "");
      return withoutHeading.replace(BOLD_INLINE, (_m, a, b) => a ?? b);
    })
    .join("\n");
}

export function textToEmailHtml(text: string): string {
  const paragraphs = text.split(/\n{2,}/);
  const html: string[] = [];

  for (const paragraph of paragraphs) {
    const lines = paragraph.split(/\n/).filter((line) => line.trim() !== "");
    if (lines.length === 0) continue;

    const isBulletBlock = lines.every((line) => BULLET_LINE.test(line.trim()));
    const isNumberedBlock = lines.every((line) => NUMBERED_LINE.test(line.trim()));

    if (isBulletBlock) {
      const items = lines.map((line) => {
        const match = line.trim().match(BULLET_LINE)!;
        return `<li style="margin:0 0 6px 0">${inlineMarkdownToHtml(match[1])}</li>`;
      });
      html.push(`<ul style="margin:0 0 14px 0;padding-left:20px;line-height:1.55">${items.join("")}</ul>`);
      continue;
    }

    if (isNumberedBlock) {
      const items = lines.map((line) => {
        const match = line.trim().match(NUMBERED_LINE)!;
        return `<li style="margin:0 0 6px 0">${inlineMarkdownToHtml(match[1])}</li>`;
      });
      html.push(`<ol style="margin:0 0 14px 0;padding-left:20px;line-height:1.55">${items.join("")}</ol>`);
      continue;
    }

    const joined = lines.map(inlineMarkdownToHtml).join("<br/>");
    html.push(`<p style="margin:0 0 14px 0;line-height:1.55">${joined}</p>`);
  }

  return html.join("");
}

export function renderSignatureHtml(profile: OutreachProfile): string {
  if (profile.signature?.trim()) return textToEmailHtml(profile.signature.trim());

  const lines = [
    escapeHtml("Best,"),
    escapeHtml(profile.fullName),
    [profile.jobTitle, profile.companyName].filter((value): value is string => Boolean(value)).map(escapeHtml).join(" | "),
    profile.senderEmail ? `Email: <a href="mailto:${escapeHtml(profile.senderEmail)}">${escapeHtml(profile.senderEmail)}</a>` : null,
    profile.phone ? `Phone: ${escapeHtml(profile.phone)}` : null,
    htmlLinkLine("Portfolio", profile.portfolioUrl),
    htmlLinkLine("Website", profile.companyWebsiteUrl),
    htmlLinkLine("LinkedIn", profile.linkedinUrl),
    htmlLinkLine("GitHub", profile.githubUrl),
    htmlLinkLine("Behance", profile.behanceUrl),
    htmlLinkLine("Dribbble", profile.dribbbleUrl),
    htmlLinkLine("Book a time", profile.bookingUrl),
  ].filter(Boolean);

  return `<p style="margin:18px 0 0 0;line-height:1.55">${lines.join("<br/>")}</p>`;
}

export function appendSignatureText(body: string, profile: OutreachProfile): string {
  return `${stripLightMarkdown(body.trim())}\n\n${renderSignatureText(profile)}`.trim();
}

export function appendSignatureHtml(body: string, profile: OutreachProfile): string {
  return `${textToEmailHtml(body.trim())}${renderSignatureHtml(profile)}`;
}

export function renderComplianceFooterText(unsubscribeUrl: string, profile?: Pick<OutreachProfile, "physicalAddress" | "companyName" | "fullName"> | null): string {
  const sender = profile?.companyName || profile?.fullName || env.EMAIL_FROM_NAME;
  const address = profile?.physicalAddress || env.SENDER_PHYSICAL_ADDRESS;
  return ["--", sender, address, "Don't want future emails?", `Unsubscribe: ${unsubscribeUrl}`]
    .filter(Boolean)
    .join("\n");
}

export function renderComplianceFooterHtml(unsubscribeUrl: string, profile?: Pick<OutreachProfile, "physicalAddress" | "companyName" | "fullName"> | null): string {
  const sender = profile?.companyName || profile?.fullName || env.EMAIL_FROM_NAME;
  const address = profile?.physicalAddress || env.SENDER_PHYSICAL_ADDRESS;
  const addressLine = address ? `<br/>${escapeHtml(address)}` : "";
  return `<hr style="border:none;border-top:1px solid #ddd;margin:22px 0 12px 0"/><p style="font-size:12px;line-height:1.5;color:#666;margin:0">${escapeHtml(sender)}${addressLine}<br/>Don't want future emails? <a href="${escapeHtml(unsubscribeUrl)}">Unsubscribe</a></p>`;
}
