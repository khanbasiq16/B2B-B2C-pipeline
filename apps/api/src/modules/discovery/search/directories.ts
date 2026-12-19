/**
 * Domains that appear in business searches but are directories, marketplaces,
 * social networks or publishers — not the business itself. Results on these
 * domains are recorded as skipped instead of becoming leads.
 */
const DIRECTORY_DOMAINS = [
  "google.com", "youtube.com", "facebook.com", "instagram.com", "linkedin.com", "twitter.com", "x.com",
  "tiktok.com", "pinterest.com", "reddit.com", "quora.com", "wikipedia.org", "medium.com",
  "yelp.com", "yellowpages.com", "yp.com", "bbb.org", "angi.com", "angieslist.com", "homeadvisor.com",
  "thumbtack.com", "houzz.com", "porch.com", "nextdoor.com", "mapquest.com", "manta.com", "superpages.com",
  "chamberofcommerce.com", "citysearch.com", "merchantcircle.com", "bark.com", "networx.com", "buildzoom.com",
  "expertise.com", "threebestrated.com", "birdeye.com", "trustpilot.com", "glassdoor.com", "indeed.com",
  "ziprecruiter.com", "craigslist.org", "amazon.com", "ebay.com", "etsy.com", "tripadvisor.com",
  "opentable.com", "zillow.com", "realtor.com", "redfin.com", "healthgrades.com", "zocdoc.com", "vitals.com",
  "avvo.com", "justia.com", "findlaw.com", "lawyers.com", "martindale.com", "upcity.com", "clutch.co",
  "forbes.com", "nytimes.com", "usnews.com", "consumeraffairs.com", "bizjournals.com", "dnb.com",
  "zoominfo.com", "crunchbase.com", "bloomberg.com", "inc.com", "patch.com", "groupon.com", "nerdwallet.com",
  "fixr.com", "homeguide.com", "modernize.com", "roofingcalc.com", "foursquare.com",
];
// Reviewed: retailers and brands that sell directly (e.g. homedepot.com, apple.com)
// were removed — they are real businesses, not directories. Matching is by exact
// domain or subdomain, so "notyelp.com" is never caught by "yelp.com".

export function isDirectoryDomain(domain: string | null | undefined): boolean {
  if (!domain) return false;
  const d = domain.toLowerCase().replace(/^www\./, "");
  return DIRECTORY_DOMAINS.some((x) => d === x || d.endsWith(`.${x}`));
}
