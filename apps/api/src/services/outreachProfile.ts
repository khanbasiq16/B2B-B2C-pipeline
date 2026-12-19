import { desc, eq } from "drizzle-orm";
import { db } from "../db/client";
import { outreachProfiles } from "../db/schema";
import { env } from "../lib/env";

export type OutreachProfile = typeof outreachProfiles.$inferSelect;

export function defaultOutreachProfile(): Omit<OutreachProfile, "id" | "createdAt" | "updatedAt"> {
  return {
    fullName: env.SENDER_NAME || env.EMAIL_FROM_NAME || "Outreach",
    jobTitle: null,
    companyName: env.EMAIL_FROM_NAME || null,
    senderEmail: env.EMAIL_FROM_ADDRESS || null,
    replyToEmail: env.EMAIL_REPLY_TO || env.EMAIL_FROM_ADDRESS || null,
    phone: null,
    portfolioUrl: null,
    companyWebsiteUrl: null,
    githubUrl: null,
    linkedinUrl: null,
    behanceUrl: null,
    dribbbleUrl: null,
    bookingUrl: null,
    location: null,
    bio: null,
    defaultCta: "Would it be useful if I sent over a few specific redesign ideas?",
    signature: null,
    physicalAddress: env.SENDER_PHYSICAL_ADDRESS || null,
    label: null,
    whatWeDo: null,
    servicesOffered: null,
    idealCustomer: null,
    targetIndustries: [],
    valueProposition: null,
    preferredTone: "professional",
    messageLength: "short",
    whatsappIntro: null,
    isDefault: false,
  };
}

export async function getOutreachProfile(): Promise<OutreachProfile | null> {
  // The default profile first, then the most recently edited one.
  const [profile] = await db.select().from(outreachProfiles).orderBy(desc(outreachProfiles.isDefault), desc(outreachProfiles.updatedAt)).limit(1);
  return profile ?? null;
}

export async function getEffectiveOutreachProfile() {
  const profile = await getOutreachProfile();
  return profile ?? {
    id: "env-default",
    ...defaultOutreachProfile(),
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

/** A specific AI outreach profile (campaign setting), or the default one. */
export async function getOutreachProfileFor(profileId: string | null | undefined) {
  if (profileId) {
    const [p] = await db.select().from(outreachProfiles).where(eq(outreachProfiles.id, profileId));
    if (p) return p;
  }
  return getEffectiveOutreachProfile();
}

/** Fields the AI pitch needs; missing ones must be filled in by the user, never invented. */
export function missingPitchFields(p: Pick<OutreachProfile, "companyName" | "whatWeDo" | "servicesOffered" | "valueProposition">): string[] {
  const out: string[] = [];
  if (!p.companyName?.trim()) out.push("My company name");
  if (!p.whatWeDo?.trim()) out.push("What my company does");
  if (!p.servicesOffered?.trim()) out.push("Products / services I offer");
  if (!p.valueProposition?.trim()) out.push("Value proposition");
  return out;
}
