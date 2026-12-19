export const DEFAULT_INPUT_TEMPLATE = {
  searchStringsArray: ["{{businessType}}"],
  locationQuery: "{{location}}",
  maxCrawledPlacesPerSearch: "{{limit}}",
  language: "en",
  website: "withWebsite",
  skipClosedPlaces: true,
  scrapeContacts: true,
};

export const DEFAULT_OUTPUT_MAPPING = {
  companyName: "title",
  website: "website",
  email: "emails.0",
  phone: "phone",
  address: "address",
  city: "city",
  state: "state",
  country: "countryCode",
  category: "categoryName",
  googleMapsUrl: "url",
  rating: "totalScore",
  reviews: "reviewsCount",
  linkedin: "linkedIns.0",
  facebook: "facebooks.0",
  instagram: "instagrams.0",
  contactPageUrl: "servicesLink",
  permanentlyClosed: "permanentlyClosed",
  temporarilyClosed: "temporarilyClosed",
};

export const INSTAGRAM_PROFILE_INPUT_TEMPLATE = {
  usernames: ["instagram"],
  resultsLimit: "{{limit}}",
  proxyConfiguration: {
    useApifyProxy: true,
  },
};

export const INSTAGRAM_PROFILE_OUTPUT_MAPPING = {
  companyName: "fullName",
  website: "externalUrl",
  email: "businessEmail",
  phone: "businessPhoneNumber",
  category: "businessCategoryName",
  instagram: "url",
  rating: "followersCount",
  reviews: "postsCount",
};

export const SCRAPER_PRESETS = {
  google_maps_places: {
    actorType: "Google Maps / Places",
    capabilities: ["Business Search", "Location Search", "Website", "Phone", "Reviews", "Google Maps URL"],
    inputSchemaJson: DEFAULT_INPUT_TEMPLATE,
    outputMappingJson: DEFAULT_OUTPUT_MAPPING,
  },
  google_maps_email: {
    actorType: "Google Maps + Emails",
    capabilities: ["Business Search", "Location Search", "Email Discovery", "Website", "Phone", "Reviews"],
    inputSchemaJson: DEFAULT_INPUT_TEMPLATE,
    outputMappingJson: DEFAULT_OUTPUT_MAPPING,
  },
  contact_discovery: {
    actorType: "Contact Discovery",
    capabilities: ["Email Discovery", "Phone Discovery", "Website Discovery"],
    inputSchemaJson: DEFAULT_INPUT_TEMPLATE,
    outputMappingJson: DEFAULT_OUTPUT_MAPPING,
  },
  instagram_profile: {
    actorType: "Instagram Profile Scraper",
    capabilities: ["Social Profile", "Website", "Email Discovery", "Phone Discovery"],
    inputSchemaJson: INSTAGRAM_PROFILE_INPUT_TEMPLATE,
    outputMappingJson: INSTAGRAM_PROFILE_OUTPUT_MAPPING,
  },
  custom: {
    actorType: "Custom Apify Actor",
    capabilities: ["Business Search"],
    inputSchemaJson: DEFAULT_INPUT_TEMPLATE,
    outputMappingJson: DEFAULT_OUTPUT_MAPPING,
  },
};
