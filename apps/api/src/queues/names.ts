export const QUEUE_NAMES = {
  scrape: "scrape",
  pollScrape: "poll-scrape",
  ingest: "ingest",
  qualify: "qualify",
  generateEmail: "generate-email",
  sendEmail: "send-email",
  websiteCrawl: "website-crawl",
  discoverySource: "discovery-source",
  discoveryCrawl: "discovery-crawl",
  outreachGenerate: "outreach-generate",
} as const;

export const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: "exponential" as const, delay: 5000 },
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 86400 },
};
