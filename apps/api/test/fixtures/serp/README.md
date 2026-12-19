# SERP fixtures

`real/` holds sanitized Google results pages captured manually from a normal browser session.
`test/discovery/realSerp.test.ts` checks every `real/<name>.html` against `real/<name>.expected.json`.

**Status: no real captures yet — real-world parser validation is PENDING.**

## Adding a real capture

1. Search Google in Chrome as a normal user (no automation).
2. Save the page: Ctrl+S → "Webpage, HTML only".
3. Sanitize it (removes scripts, styles, images, inline handlers and the account area):
   ```
   cd apps/api
   npx tsx src/scripts/sanitizeSerpFixture.ts "C:\path\saved.html" roofing-dallas-desktop "https://www.google.com/search?q=roofing+dallas"
   ```
4. Open `real/roofing-dallas-desktop.expected.json` and **correct it by hand** against what the page
   showed: every organic result URL, each ad's landing URL and whether Google labelled it Sponsored
   (`VERIFIED`) or not, and local-pack names. The file starts with the parser's own output, so an
   unreviewed file proves nothing.
5. Remove the `note` field once reviewed, then run `npm test`.

Cover, over time: ads at the top and bottom, several ads, no ads, local pack, page 2, mobile layout
(Chrome DevTools device mode), redirect links, a query dominated by directories.
