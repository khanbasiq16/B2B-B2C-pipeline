import { parsePhoneNumberFromString } from "libphonenumber-js";

/** E.164 ("+923001234567") or null. A number without "+" is only accepted with a default country. */
export function toE164(raw: string | null | undefined, defaultCountry?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const parsed = trimmed.startsWith("+")
    ? parsePhoneNumberFromString(trimmed)
    : defaultCountry
      ? parsePhoneNumberFromString(trimmed, defaultCountry.toUpperCase() as any)
      : parsePhoneNumberFromString(`+${trimmed.replace(/[^\d]/g, "")}`);
  return parsed && parsed.isValid() ? parsed.number : null;
}

/** "+923001234567" → "923001234567@s.whatsapp.net" (Baileys user JID). */
export function e164ToJid(e164: string): string {
  return `${e164.replace(/[^\d]/g, "")}@s.whatsapp.net`;
}

/** "923001234567@s.whatsapp.net" / "923001234567:12@s.whatsapp.net" → "+923001234567". */
export function jidToE164(jid: string | null | undefined): string | null {
  if (!jid) return null;
  const [userPart, server] = jid.split("@");
  // Only user JIDs carry a phone number (not groups, broadcasts or @lid ids).
  if (server !== "s.whatsapp.net" && server !== "c.us") return null;
  const user = userPart?.split(":")[0] ?? "";
  return /^\d{6,15}$/.test(user) ? `+${user}` : null;
}

/**
 * A WhatsApp number the business itself published as a click-to-chat link
 * (wa.me/<n>, api.whatsapp.com/send?phone=<n>, whatsapp://send?phone=<n>).
 * A plain phone number is never treated as a WhatsApp number.
 */
export function whatsappFromLink(href: string | null | undefined): string | null {
  if (!href) return null;
  let digits: string | null = null;
  try {
    if (/^whatsapp:/i.test(href)) {
      digits = new URL(href.replace(/^whatsapp:\/\//i, "https://x/")).searchParams.get("phone");
    } else {
      const u = new URL(href);
      const host = u.hostname.toLowerCase().replace(/^www\./, "");
      if (host === "wa.me") digits = u.pathname.split("/").filter(Boolean)[0] ?? null;
      else if (host === "api.whatsapp.com" || host === "web.whatsapp.com" || host === "whatsapp.com") {
        digits = u.searchParams.get("phone");
      }
    }
  } catch {
    return null;
  }
  if (!digits) return null;
  const clean = digits.replace(/[^\d]/g, "");
  if (clean.length < 7 || clean.length > 15) return null;
  return toE164(`+${clean}`);
}
