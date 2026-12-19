import type { CheerioAPI } from "cheerio";

export type SocialNetwork = "facebook" | "instagram" | "linkedin" | "youtube" | "tiktok" | "x" | "pinterest" | "yelp";

export interface SocialProfiles {
  facebook?: string;
  instagram?: string;
  linkedin?: string;
  youtube?: string;
  tiktok?: string;
  x?: string;
  pinterest?: string;
  yelp?: string;
}

const NETWORKS: { network: SocialNetwork; hosts: RegExp; profilePath: RegExp }[] = [
  // Share/intent/plugin links point at the platform, not the business profile.
  { network: "facebook", hosts: /(^|\.)facebook\.com$|(^|\.)fb\.com$/, profilePath: /^\/(?!sharer|share|dialog|plugins|tr|login|help|policies|privacy)[^/?#]+/i },
  { network: "instagram", hosts: /(^|\.)instagram\.com$/, profilePath: /^\/(?!p\/|explore|accounts|reel\/)[^/?#]+/i },
  { network: "linkedin", hosts: /(^|\.)linkedin\.com$/, profilePath: /^\/(company|in|school)\/[^/?#]+/i },
  { network: "youtube", hosts: /(^|\.)youtube\.com$/, profilePath: /^\/(@[^/?#]+|channel\/[^/?#]+|c\/[^/?#]+|user\/[^/?#]+)/i },
  { network: "tiktok", hosts: /(^|\.)tiktok\.com$/, profilePath: /^\/@[^/?#]+/i },
  { network: "x", hosts: /(^|\.)(twitter|x)\.com$/, profilePath: /^\/(?!intent|share|home|i\/)[A-Za-z0-9_]{1,15}\/?$/ },
  { network: "pinterest", hosts: /(^|\.)pinterest\.com$/, profilePath: /^\/(?!pin\/)[^/?#]+\/?$/i },
  { network: "yelp", hosts: /(^|\.)yelp\.com$/, profilePath: /^\/biz\/[^/?#]+/i },
];

/** Classifies one URL as a social profile, returning a cleaned profile URL. */
export function classifySocialUrl(raw: string): { network: SocialNetwork; url: string } | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/^www\.|^m\.|^mobile\./, "");
  for (const n of NETWORKS) {
    if (!n.hosts.test(host)) continue;
    const match = u.pathname.match(n.profilePath);
    if (!match) return null;
    // Keep only the profile part of the path; drop tracking query strings.
    return { network: n.network, url: `https://${host === "fb.com" ? "facebook.com" : host}${match[0].replace(/\/$/, "")}` };
  }
  return null;
}

/** First profile per network found among the page's links. */
export function extractSocialProfiles($: CheerioAPI, pageUrl: string): SocialProfiles {
  const out: SocialProfiles = {};
  $("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    if (!href) return;
    let abs: string;
    try {
      abs = new URL(href, pageUrl).toString();
    } catch {
      return;
    }
    const hit = classifySocialUrl(abs);
    if (hit && !out[hit.network]) out[hit.network] = hit.url;
  });
  return out;
}
