import { existsSync, readdirSync, readFileSync } from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { parseGoogleSerp } from "../../src/modules/discovery/search/serpParser";

// Real, manually captured and hand-reviewed pages (see test/fixtures/serp/README.md).
const DIR = path.join(__dirname, "../fixtures/serp/real");
const fixtures = existsSync(DIR) ? readdirSync(DIR).filter((f) => f.endsWith(".html")) : [];

describe("real Google captures", () => {
  it.skipIf(fixtures.length > 0)("PENDING: no real captures have been added yet", () => {
    expect(fixtures).toHaveLength(0);
  });

  for (const file of fixtures) {
    const name = file.replace(/\.html$/, "");
    it(name, () => {
      const expected = JSON.parse(readFileSync(path.join(DIR, `${name}.expected.json`), "utf8"));
      expect(expected.note, "expected.json has not been reviewed by hand").toBeUndefined();
      const parsed = parseGoogleSerp(readFileSync(path.join(DIR, file), "utf8"), expected.pageUrl);
      expect(parsed.organic.map((o) => o.url)).toEqual(expected.organicUrls);
      expect(parsed.sponsored.map((s) => ({ status: s.status, landingPageUrl: s.landingPageUrl, headline: s.headline }))).toEqual(expected.sponsored);
      expect(parsed.local.map((l) => l.name)).toEqual(expected.localNames);
    });
  }
});
