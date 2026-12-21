import { Router } from "express";
import { desc, eq } from "drizzle-orm";
import { upsertOutreachProfileSchema } from "@leadgen/shared";
import { aiService } from "../ai/service";
import { AIProviderError, AI_ERROR_MESSAGES } from "../ai/types";
import { db } from "../db/client";
import { outreachProfiles } from "../db/schema";
import { defaultOutreachProfile, getEffectiveOutreachProfile, missingPitchFields } from "../services/outreachProfile";
import { z } from "zod";

export const outreachProfileRouter = Router();

function clean(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

outreachProfileRouter.get("/", async (_req, res) => {
  const profile = await getEffectiveOutreachProfile();
  res.json({ profile });
});

outreachProfileRouter.put("/", async (req, res) => {
  const parsed = upsertOutreachProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "invalid profile", details: parsed.error.flatten() });
  }

  const data = parsed.data;
  const values = {
    fullName: data.fullName.trim(),
    jobTitle: clean(data.jobTitle),
    companyName: clean(data.companyName),
    senderEmail: clean(data.senderEmail),
    replyToEmail: clean(data.replyToEmail),
    phone: clean(data.phone),
    portfolioUrl: clean(data.portfolioUrl),
    companyWebsiteUrl: clean(data.companyWebsiteUrl),
    githubUrl: clean(data.githubUrl),
    linkedinUrl: clean(data.linkedinUrl),
    behanceUrl: clean(data.behanceUrl),
    dribbbleUrl: clean(data.dribbbleUrl),
    bookingUrl: clean(data.bookingUrl),
    location: clean(data.location),
    bio: clean(data.bio),
    defaultCta: clean(data.defaultCta),
    signature: clean(data.signature),
    physicalAddress: clean(data.physicalAddress),
    updatedAt: new Date(),
  };

  const [existing] = await db.select().from(outreachProfiles).orderBy(desc(outreachProfiles.isDefault), desc(outreachProfiles.updatedAt)).limit(1);
  const [profile] = existing
    ? await db.update(outreachProfiles).set(values).where(eq(outreachProfiles.id, existing.id)).returning()
    : await db.insert(outreachProfiles).values({ ...defaultOutreachProfile(), ...values }).returning();

  res.json({ profile });
});

outreachProfileRouter.post("/generate-bio", async (req, res) => {
  const input = req.body as Record<string, unknown>;
  const fullName = clean(typeof input.fullName === "string" ? input.fullName : undefined);
  if (!fullName) {
    return res.status(400).json({ error: "full name is required to generate a bio" });
  }

  const field = (key: string, label: string) => {
    const value = clean(typeof input[key] === "string" ? (input[key] as string) : undefined);
    return value ? `${label}: ${value}` : null;
  };

  const details = [
    field("jobTitle", "Job title"),
    field("companyName", "Company/agency"),
    field("location", "Location/service area"),
    field("portfolioUrl", "Portfolio"),
    field("companyWebsiteUrl", "Company website"),
    field("linkedinUrl", "LinkedIn"),
    field("githubUrl", "GitHub"),
    field("behanceUrl", "Behance"),
    field("dribbbleUrl", "Dribbble"),
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n");

  try {
    const result = await aiService.generate(
      {
        system:
          "You write short first-person professional bios for someone sending cold outreach emails. " +
          "Return plain text only: no markdown, no quotes, no labels, no line breaks. " +
          "2-4 sentences, under 400 characters. Confident, human, specific to the details given. " +
          "Never invent facts that were not provided.",
        messages: [
          {
            role: "user",
            content: `Name: ${fullName}\n${details || "No other details provided."}\n\nWrite the bio now.`,
          },
        ],
        temperature: 0.7,
        maxTokens: 220,
      },
      { feature: "GENERAL_AI" }
    );

    const bio = result.text.trim().replace(/^["']|["']$/g, "");
    if (!bio) return res.status(502).json({ error: "AI returned an empty response" });
    res.json({ bio: bio.slice(0, 1200) });
  } catch (err) {
    if (err instanceof AIProviderError) {
      return res.status(422).json({ error: AI_ERROR_MESSAGES[err.code] ?? err.providerMessage });
    }
    res.status(500).json({ error: (err as Error).message });
  }
});

interface GeneratedOffer {
  whatWeDo: string;
  servicesOffered: string;
  valueProposition: string;
}

function validateGeneratedOffer(value: unknown): GeneratedOffer | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const whatWeDo = clean(typeof raw.whatWeDo === "string" ? raw.whatWeDo : undefined);
  const servicesOffered = clean(typeof raw.servicesOffered === "string" ? raw.servicesOffered : undefined);
  const valueProposition = clean(typeof raw.valueProposition === "string" ? raw.valueProposition : undefined);
  if (!whatWeDo || !servicesOffered || !valueProposition) return null;
  return {
    whatWeDo: whatWeDo.slice(0, 2000),
    servicesOffered: servicesOffered.slice(0, 2000),
    valueProposition: valueProposition.slice(0, 2000),
  };
}

outreachProfileRouter.post("/generate-offer", async (req, res) => {
  const input = (req.body ?? {}) as Record<string, unknown>;
  const field = (key: string, label: string) => {
    const value = clean(typeof input[key] === "string" ? (input[key] as string) : undefined);
    return value ? `${label}: ${value}` : null;
  };
  const industries = Array.isArray(input.targetIndustries)
    ? input.targetIndustries.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim())
    : typeof input.targetIndustries === "string"
      ? input.targetIndustries.split(",").map((v) => v.trim()).filter(Boolean)
      : [];

  const anchorPresent = Boolean(
    clean(typeof input.jobTitle === "string" ? input.jobTitle : undefined) ||
      clean(typeof input.companyName === "string" ? input.companyName : undefined) ||
      clean(typeof input.companyWebsiteUrl === "string" ? input.companyWebsiteUrl : undefined) ||
      clean(typeof input.whatWeDo === "string" ? input.whatWeDo : undefined) ||
      clean(typeof input.servicesOffered === "string" ? input.servicesOffered : undefined) ||
      clean(typeof input.valueProposition === "string" ? input.valueProposition : undefined)
  );
  if (!anchorPresent) {
    return res.status(400).json({ error: "enter your job title, company name, or website first" });
  }

  const details = [
    field("fullName", "Sender name"),
    field("jobTitle", "Job title / role"),
    field("companyName", "Company name"),
    field("companyWebsiteUrl", "Company website"),
    field("idealCustomer", "Ideal customer"),
    industries.length ? `Target industries: ${industries.join(", ")}` : null,
    field("preferredTone", "Preferred tone"),
    field("whatWeDo", "Existing 'what we do' notes"),
    field("servicesOffered", "Existing services notes"),
    field("valueProposition", "Existing value proposition notes"),
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n");

  try {
    const { value } = await aiService.generateJson(
      {
        system:
          "You draft concise, honest business-offer details for a B2B outreach profile based ONLY on the facts given.\n" +
          "Hard rules:\n" +
          "- Never invent years of experience, client counts, revenue metrics, awards, case studies, or guarantees.\n" +
          "- Keep each field plain text (no markdown, no bullet symbols, no surrounding quotes).\n" +
          "- whatWeDo: 1-2 short sentences describing what the sender/company does.\n" +
          "- servicesOffered: concise comma-separated list of realistic services/products directly tied to the provided role/notes.\n" +
          "- valueProposition: 1-2 short sentences on why a prospect should care, using only honest, defensible claims.\n" +
          "- Output valid JSON only matching exactly: {\"whatWeDo\": string, \"servicesOffered\": string, \"valueProposition\": string}.",
        messages: [
          {
            role: "user",
            content: `${details}\n\nGenerate the JSON offer details now.`,
          },
        ],
        temperature: 0.5,
        maxTokens: 450,
      },
      { feature: "GENERAL_AI", validate: validateGeneratedOffer }
    );

    if (!value) {
      return res.status(502).json({ error: "AI returned an unusable response" });
    }
    res.json(value);
  } catch (err) {
    if (err instanceof AIProviderError) {
      return res.status(422).json({ error: AI_ERROR_MESSAGES[err.code] ?? err.providerMessage });
    }
    res.status(500).json({ error: (err as Error).message });
  }
});

// ---- AI outreach profiles (one per product/service) ----
const pitchProfileSchema = z.object({
  label: z.string().trim().min(1).max(120),
  fullName: z.string().trim().min(1).max(120),
  jobTitle: z.string().trim().max(120).nullish(),
  companyName: z.string().trim().max(200).nullish(),
  companyWebsiteUrl: z.string().trim().max(300).nullish(),
  senderEmail: z.string().trim().max(200).nullish(),
  whatWeDo: z.string().trim().max(2000).nullish(),
  servicesOffered: z.string().trim().max(2000).nullish(),
  idealCustomer: z.string().trim().max(2000).nullish(),
  targetIndustries: z.array(z.string().trim().min(1).max(100)).max(30).default([]),
  valueProposition: z.string().trim().max(2000).nullish(),
  preferredTone: z.enum(["professional", "friendly", "consultative", "direct"]).default("professional"),
  messageLength: z.enum(["short", "medium", "long"]).default("short"),
  defaultCta: z.string().trim().max(500).nullish(),
  signature: z.string().trim().max(2000).nullish(),
  whatsappIntro: z.string().trim().max(500).nullish(),
  physicalAddress: z.string().trim().max(500).nullish(),
  isDefault: z.boolean().default(false),
});

const withMissing = <T extends Parameters<typeof missingPitchFields>[0]>(p: T) => ({ ...p, missingForPitch: missingPitchFields(p) });

outreachProfileRouter.get("/profiles", async (_req, res) => {
  const rows = await db.select().from(outreachProfiles).orderBy(desc(outreachProfiles.isDefault), desc(outreachProfiles.updatedAt));
  res.json({ profiles: rows.map(withMissing) });
});

async function saveProfile(id: string | null, body: unknown) {
  const parsed = pitchProfileSchema.safeParse(body);
  if (!parsed.success) return { error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
  const d = parsed.data;
  const values = {
    ...Object.fromEntries(Object.entries(d).map(([k, v]) => [k, typeof v === "string" ? clean(v) : v ?? null])),
    fullName: d.fullName,
    label: d.label,
    targetIndustries: d.targetIndustries,
    preferredTone: d.preferredTone,
    messageLength: d.messageLength,
    isDefault: d.isDefault,
    updatedAt: new Date(),
  } as Partial<typeof outreachProfiles.$inferInsert>;
  return db.transaction(async (tx) => {
    if (d.isDefault) await tx.update(outreachProfiles).set({ isDefault: false });
    const [row] = id
      ? await tx.update(outreachProfiles).set(values).where(eq(outreachProfiles.id, id)).returning()
      : await tx.insert(outreachProfiles).values({ ...defaultOutreachProfile(), ...values } as typeof outreachProfiles.$inferInsert).returning();
    return { profile: row ? withMissing(row) : null };
  });
}

outreachProfileRouter.post("/profiles", async (req, res) => {
  const r = await saveProfile(null, req.body);
  if ("error" in r) return res.status(400).json({ error: r.error });
  res.status(201).json(r);
});

outreachProfileRouter.put("/profiles/:id", async (req, res) => {
  const r = await saveProfile(req.params.id, req.body);
  if ("error" in r) return res.status(400).json({ error: r.error });
  if (!r.profile) return res.status(404).json({ error: "profile not found" });
  res.json(r);
});

outreachProfileRouter.delete("/profiles/:id", async (req, res) => {
  const { campaigns } = await import("../db/schema");
  const used = await db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.outreachProfileId, req.params.id)).limit(1);
  if (used.length) return res.status(409).json({ error: "profile is used by a campaign" });
  await db.delete(outreachProfiles).where(eq(outreachProfiles.id, req.params.id));
  res.status(204).end();
});
