/**
 * Turns a Google results page you saved from your own browser into a test
 * fixture: removes scripts, styles, inline handlers, images and the account
 * area (name/email/avatar), then writes <name>.html and a starter
 * <name>.expected.json with what the parser currently finds — which you must
 * review against the page and correct by hand.
 *
 *   npx tsx src/scripts/sanitizeSerpFixture.ts saved-page.html roofing-dallas "https://www.google.com/search?q=roofing+dallas"
 */
import { readFileSync, writeFileSync, mkdirSync } from "fs";
import path from "path";
import * as cheerio from "cheerio";
import { parseGoogleSerp } from "../modules/discovery/search/serpParser";

const [input, name, pageUrl] = process.argv.slice(2);
if (!input || !name || !pageUrl) {
  console.error("usage: sanitizeSerpFixture.ts <saved.html> <fixture-name> <google-search-url>");
  process.exit(1);
}
if (!/^[a-z0-9-]+$/.test(name)) {
  console.error("fixture name: lowercase letters, digits and dashes only");
  process.exit(1);
}

const $ = cheerio.load(readFileSync(input, "utf8"));
$("script, style, noscript, link, meta, iframe, img, svg, video, picture, source").remove();
// Signed-in account area and other personal UI.
$("#gb, [aria-label*='Google Account' i], [href*='accounts.google.com'], [href*='myaccount.google.com']").remove();
$("*").each((_, el) => {
  for (const attr of Object.keys((el as any).attribs ?? {})) {
    if (/^on/i.test(attr) || attr === "style" || attr === "srcset" || attr === "jsaction" || attr === "data-ved") $(el).removeAttr(attr);
  }
});
const html = $.html().replace(/[A-Za-z0-9._%+-]+@gmail\.com/g, "redacted@example.invalid");

const dir = path.join(__dirname, "../../test/fixtures/serp/real");
mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, `${name}.html`), html);

const parsed = parseGoogleSerp(html, pageUrl);
const expected = {
  pageUrl,
  note: "REVIEW BY HAND against the original page before committing; these values were produced by the parser itself.",
  organicUrls: parsed.organic.map((o) => o.url),
  sponsored: parsed.sponsored.map((s) => ({ status: s.status, landingPageUrl: s.landingPageUrl, headline: s.headline })),
  localNames: parsed.local.map((l) => l.name),
};
writeFileSync(path.join(dir, `${name}.expected.json`), JSON.stringify(expected, null, 2) + "\n");
console.log(`wrote test/fixtures/serp/real/${name}.html and .expected.json — organic ${parsed.organic.length}, sponsored ${parsed.sponsored.length}, local ${parsed.local.length}`);
if (parsed.warnings.length) console.log("warnings:", parsed.warnings.join("; "));
