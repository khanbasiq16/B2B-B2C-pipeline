import "dotenv/config";
import { eq, inArray } from "drizzle-orm";
import { db } from "../src/db/client";
import { businessLeads, discoveryJobs, discoveryResults } from "../src/db/schema";
(async () => {
  const ids = (await db.select({ id: discoveryJobs.id }).from(discoveryJobs).where(eq(discoveryJobs.createdBy, "real-test"))).map((j) => j.id);
  const leadIds = (ids.length ? await db.selectDistinct({ id: discoveryResults.businessLeadId }).from(discoveryResults).where(inArray(discoveryResults.jobId, ids)) : []).map((l) => l.id).filter(Boolean) as string[];
  if (ids.length) await db.delete(discoveryJobs).where(inArray(discoveryJobs.id, ids));
  if (leadIds.length) await db.delete(businessLeads).where(inArray(businessLeads.id, leadIds));
  console.log(`deleted ${ids.length} job(s), ${leadIds.length} lead(s)`);
  process.exit(0);
})();
