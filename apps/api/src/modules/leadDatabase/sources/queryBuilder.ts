import type { DiscoveryLocation } from "../../../db/schema";
import type { DiscoveryQuery } from "./types";

export function locationLabel(l: DiscoveryLocation): string {
  return [l.city, l.state, l.country ?? l.countryCode].filter(Boolean).join(", ");
}

/**
 * Text query for search providers, e.g. "web development agencies in London, United Kingdom".
 * Keywords are OR'ed so one query covers the job's synonyms.
 */
export function buildSearchQuery(q: DiscoveryQuery): string {
  const what = [q.category ?? q.industry, ...q.keywords].filter(Boolean).map((t) => t!.trim()).filter(Boolean);
  const unique = [...new Set(what.map((w) => w.toLowerCase()))].map((w) => what.find((x) => x.toLowerCase() === w)!);
  const subject = unique.length > 1 ? `(${unique.slice(0, 4).map((w) => `"${w}"`).join(" OR ")})` : unique[0] ?? "companies";
  const where = locationLabel(q.location);
  return where ? `${subject} in ${where}` : subject;
}

/** One query per location; a job with no location gets one location-less query. */
export function queriesForJob(job: {
  industry: string | null;
  category: string | null;
  keywords: string[];
  locations: DiscoveryLocation[];
  requireWebsite: boolean;
  seedUrls?: string[];
  options?: { qualification?: { businessTypes?: DiscoveryQuery["businessTypes"] } } | null;
}, limit: number): DiscoveryQuery[] {
  const locations = job.locations.length > 0 ? job.locations : [{}];
  return locations.map((location) => ({
    industry: job.industry,
    category: job.category,
    keywords: job.keywords,
    location,
    requireWebsite: job.requireWebsite,
    limit,
    seedUrls: job.seedUrls,
    businessTypes: job.options?.qualification?.businessTypes ?? null,
  }));
}
