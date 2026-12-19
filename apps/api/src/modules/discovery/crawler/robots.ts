/**
 * robots.txt handling per RFC 9309: the group for our product token wins over
 * "*", the longest matching rule decides, and Allow wins a tie.
 */

interface Rule {
  allow: boolean;
  pattern: string;
  re: RegExp;
}

export interface RobotsPolicy {
  /** True when every path is disallowed (e.g. robots.txt unreachable with 5xx). */
  disallowAll: boolean;
  rules: Rule[];
  crawlDelaySeconds: number | null;
  sitemaps: string[];
}

export const ALLOW_ALL: RobotsPolicy = { disallowAll: false, rules: [], crawlDelaySeconds: null, sitemaps: [] };
export const DISALLOW_ALL: RobotsPolicy = { disallowAll: true, rules: [], crawlDelaySeconds: null, sitemaps: [] };

function patternToRegExp(pattern: string): RegExp {
  const anchored = pattern.endsWith("$");
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`);
}

/** The product token is the user agent up to the first "/" or space, e.g. "LeadDiscoveryBot". */
export function productToken(userAgent: string): string {
  return userAgent.split(/[/\s]/)[0].toLowerCase();
}

export function parseRobotsTxt(content: string, userAgent: string): RobotsPolicy {
  const token = productToken(userAgent);
  type Group = { agents: string[]; rules: Rule[]; crawlDelay: number | null };
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();

    if (key === "sitemap") {
      if (value) sitemaps.push(value);
      continue;
    }
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [], crawlDelay: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === "allow" || key === "disallow") {
      // An empty Disallow means "nothing is disallowed".
      if (!value) continue;
      current.rules.push({ allow: key === "allow", pattern: value, re: patternToRegExp(value) });
    } else if (key === "crawl-delay") {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.crawlDelay = n;
    }
  }

  const specific = groups.filter((g) => g.agents.some((a) => a !== "*" && token.includes(a)));
  const chosen = specific.length > 0 ? specific : groups.filter((g) => g.agents.includes("*"));
  return {
    disallowAll: false,
    rules: chosen.flatMap((g) => g.rules),
    crawlDelaySeconds: chosen.find((g) => g.crawlDelay !== null)?.crawlDelay ?? null,
    sitemaps,
  };
}

/** Whether a URL path (with query) may be fetched under this policy. */
export function isAllowed(policy: RobotsPolicy, url: string): boolean {
  if (policy.disallowAll) return false;
  let path: string;
  try {
    const u = new URL(url);
    path = u.pathname + u.search;
  } catch {
    return false;
  }
  if (path === "/robots.txt") return true;
  let best: Rule | null = null;
  for (const rule of policy.rules) {
    if (!rule.re.test(path)) continue;
    if (
      !best ||
      rule.pattern.length > best.pattern.length ||
      (rule.pattern.length === best.pattern.length && rule.allow && !best.allow)
    ) {
      best = rule;
    }
  }
  return best ? best.allow : true;
}

/**
 * Maps a robots.txt fetch outcome to a policy: 2xx → parse, 4xx → no
 * restrictions, 5xx or unreachable → disallow everything (RFC 9309 §2.3.1.4).
 */
export function policyFromResponse(status: number | null, body: string | null, userAgent: string): RobotsPolicy {
  if (status === null) return DISALLOW_ALL;
  if (status >= 200 && status < 300) return parseRobotsTxt(body ?? "", userAgent);
  if (status >= 400 && status < 500) return ALLOW_ALL;
  return DISALLOW_ALL;
}
