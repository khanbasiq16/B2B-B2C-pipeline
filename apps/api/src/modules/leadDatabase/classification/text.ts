/** Whole-word phrase matching shared by the classifiers. Pure functions. */

const cache = new Map<string, RegExp>();

function esc(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Regex for a phrase at word boundaries; spaces match any run of whitespace or hyphens. */
export function phraseRegex(phrase: string): RegExp {
  let re = cache.get(phrase);
  if (!re) {
    const body = phrase
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .map(esc)
      .join("[\\s-]+");
    re = new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, "giu");
    cache.set(phrase, re);
  }
  re.lastIndex = 0;
  return re;
}

export function hasPhrase(text: string, phrase: string): boolean {
  return phraseRegex(phrase).test(text);
}

export function countPhrase(text: string, phrase: string, cap = 50): number {
  return Math.min(cap, (text.match(phraseRegex(phrase)) ?? []).length);
}

/** Distinct phrases found, and their total occurrences. Longer phrases are matched first and removed so "roof repair" is not also "roof". */
export function findPhrases(text: string, phrases: string[], cap = 50): { found: string[]; total: number } {
  let t = text;
  const found: string[] = [];
  let total = 0;
  for (const p of [...new Set(phrases)].sort((a, b) => b.length - a.length)) {
    const n = countPhrase(t, p, cap);
    if (n > 0) {
      found.push(p);
      total += n;
      t = t.replace(phraseRegex(p), " ");
    }
  }
  return { found, total };
}

/** Removes phrases (false friends such as "red roof" or "retractable roof") before matching. */
export function stripPhrases(text: string, phrases: string[]): string {
  let t = text;
  for (const p of phrases) t = t.replace(phraseRegex(p), " ");
  return t;
}

export function normalizeText(s: string | null | undefined): string {
  return (s ?? "").toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ").trim();
}

export function wordCount(s: string): number {
  return s ? s.split(/\s+/).filter(Boolean).length : 0;
}
