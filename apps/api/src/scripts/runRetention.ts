/**
 * Manual retention run.
 *   npm run retention              → dry run (counts only, changes nothing)
 *   npm run retention -- --apply   → purge/delete expired evidence
 */
import "dotenv/config";
import { pool } from "../db/client";
import { redis } from "../lib/redis";
import { runRetention, settingsFromEnv } from "../modules/retention/retention";

async function main() {
  const apply = process.argv.includes("--apply");
  const result = await runRetention({ dryRun: !apply, trigger: "manual" });
  console.log(JSON.stringify({ settings: settingsFromEnv(), ...result }, null, 2));
  if (!apply) console.log("Dry run only. Re-run with --apply to purge.");
}

main()
  .catch((err) => {
    console.error("Retention failed:", (err as Error).message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
    redis.disconnect();
  });
