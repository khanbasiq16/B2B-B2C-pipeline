import { Queue } from "bullmq";
import { createRedisConnection } from "../lib/redis";
import { QUEUE_NAMES, DEFAULT_JOB_OPTIONS } from "./names";

const connection = createRedisConnection();

export const scrapeQueue = new Queue(QUEUE_NAMES.scrape, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS });
export const pollScrapeQueue = new Queue(QUEUE_NAMES.pollScrape, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS });
export const ingestQueue = new Queue(QUEUE_NAMES.ingest, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS });
export const qualifyQueue = new Queue(QUEUE_NAMES.qualify, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS });
export const generateEmailQueue = new Queue(QUEUE_NAMES.generateEmail, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS });
export const sendEmailQueue = new Queue(QUEUE_NAMES.sendEmail, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS });

export const websiteCrawlQueue = new Queue(QUEUE_NAMES.websiteCrawl, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS });

export const discoverySourceQueue = new Queue(QUEUE_NAMES.discoverySource, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS });
export const discoveryCrawlQueue = new Queue(QUEUE_NAMES.discoveryCrawl, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS });

export const outreachGenerateQueue = new Queue(QUEUE_NAMES.outreachGenerate, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS });

export const allQueues = [
  scrapeQueue,
  pollScrapeQueue,
  ingestQueue,
  qualifyQueue,
  generateEmailQueue,
  sendEmailQueue,
  websiteCrawlQueue,
  outreachGenerateQueue,
];

export interface CampaignJobData {
  campaignId: string;
}

export interface LeadJobData {
  campaignId: string;
  leadId: string;
}
