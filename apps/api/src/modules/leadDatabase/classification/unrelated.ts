/**
 * Kinds of organisation that are never a target business in themselves
 * (government, universities, sports, hotels, retail chains, …). Industry
 * independent. "Hard" kinds stay unrelated whatever their site text says (a
 * city site that mentions "roofing permits" is still a city); "soft" kinds are
 * only unrelated when the industry evidence is weak (a roofing association or
 * roofing software company is related, not unrelated).
 */

export interface UnrelatedKind {
  id: string;
  /** "Government website". */
  label: string;
  hard: boolean;
  /** Matched against the domain. */
  domain?: RegExp;
  /** Matched against encyclopedic class/description/industry and the site's own title/description. */
  text: RegExp;
  /** schema.org @type values. */
  schema?: RegExp;
}

export const UNRELATED_KINDS: UnrelatedKind[] = [
  {
    id: "GOVERNMENT",
    label: "Government website",
    hard: true,
    domain: /(^|\.)(gov|mil)(\.[a-z]{2})?$|\.gov\.[a-z]{2}$|(^|\.)(state|ci|co|city|county)\.[a-z-]+\.[a-z]{2}\.us$|(^|\.)[a-z]{2}\.us$/,
    text: /\b(u\.s\. state|us state|state of the united states|city in|city of|capital (and|of)|county seat|county in|consolidated city-county|municipality|municipal government|government agency|federal agency|state agency|city in the united states|big city|town in|village in|census-designated place|official (web)?site of the (city|state|county|town)|department of (state|revenue|labor|transportation))\b/i,
    schema: /^(GovernmentOrganization|GovernmentOffice|GovernmentBuilding|City|State|AdministrativeArea)$/,
  },
  {
    id: "EDUCATION",
    label: "University or school",
    hard: true,
    domain: /\.edu(\.[a-z]{2})?$|\.ac\.[a-z]{2}$|\.k12\./,
    text: /\b(university|college|school district|high school|community college|ncaa|intercollegiate athletics|college athletics)\b/i,
    schema: /^(CollegeOrUniversity|School|HighSchool|EducationalOrganization)$/,
  },
  {
    id: "SPORTS",
    label: "Sports organisation or venue",
    hard: true,
    text: /\b(stadium|arena|sports (team|league|club|venue|organization)|football (club|league|team)|soccer|baseball|basketball|ice hockey|professional sports league|association football|athletics department|bounce house)\b/i,
    schema: /^(SportsTeam|SportsOrganization|StadiumOrArena|SportsActivityLocation|SportsClub)$/,
  },
  {
    id: "HOSPITALITY",
    label: "Hotel, restaurant or venue",
    hard: true,
    text: /\b(hotels?|motels?|inns?|resorts?|lodging|hospitality (company|industry)|restaurants?|fast food|casino|convention cent(er|re)|bed and breakfast|motel chain|hotel chain)\b/i,
    schema: /^(Hotel|LodgingBusiness|Motel|Resort|Restaurant|FoodEstablishment|FastFoodRestaurant|Casino|EventVenue)$/,
  },
  {
    id: "TRANSPORTATION",
    label: "Transportation company",
    hard: true,
    text: /\b(intercity bus|bus (transit|company|service|operator)|charter bus|airlines?|railroad|railway|commuter (bus|rail)|transit (agency|authority)|trucking company|freight carrier|transportation company)\b/i,
    schema: /^(Airline|BusStation|BusOrCoach|TrainStation)$/,
  },
  {
    id: "AUTOMOTIVE",
    label: "Automotive brand",
    hard: true,
    text: /\b(car brand|automotive brand|automobile (manufacturer|brand|maker)|automotive industry|vehicle nameplate|motor company|luxury vehicle|car manufacturer|automaker)\b/i,
    schema: /^(AutoDealer|AutomotiveBusiness|Car)$/,
  },
  {
    id: "MILITARY",
    label: "Military or defence organisation",
    hard: true,
    text: /\b(private military|military contractor|defen[cs]e contractor|armed forces)\b/i,
  },
  {
    id: "RETAIL",
    label: "Retail chain",
    hard: false,
    text: /\b(retail (corporation|chain|company|store|stores)|department stores?|discount (store|department store)|supermarket|big-box|grocery|e-commerce retailer)\b/i,
    schema: /^(DepartmentStore|GroceryStore|ShoppingCenter)$/,
  },
  {
    id: "SOFTWARE",
    label: "Software or technology company",
    hard: false,
    text: /\b(software|saas|online marketplace|mobile app|internet company|technology company|programming tool|artificial intelligence|sharing economy)\b/i,
    schema: /^(SoftwareApplication|WebApplication|MobileApplication)$/,
  },
  {
    id: "CONSUMER_GOODS",
    label: "Consumer goods brand",
    hard: false,
    text: /\b(consumer (products|goods)|toy brand|toys?|office products|die-cast|cosmetics|household products)\b/i,
  },
  {
    id: "ENERGY",
    label: "Energy company",
    hard: false,
    text: /\b(solar energy|photovoltaics?|oil and gas|electric utility|utility company|energy storage|oil company|petroleum (company|refiner[a-z]*)|oil refiner[a-z]*)\b/i,
  },
  {
    id: "MEDIA",
    label: "Media or publisher",
    hard: false,
    text: /\b(newspaper|magazine|television (network|station)|radio station|news (site|website)|media company|publisher)\b/i,
    schema: /^(NewsMediaOrganization|NewsArticle|Periodical)$/,
  },
  {
    id: "FINANCE",
    label: "Bank, insurer or investment firm",
    hard: false,
    text: /\b(bank|insurance (company|broker|brokerage)|investment (firm|company|platform)|private equity|asset management|holding company)\b/i,
    schema: /^(BankOrCreditUnion|InsuranceAgency|FinancialService)$/,
  },
  {
    id: "ASSOCIATION",
    label: "Association or non-profit",
    hard: false,
    text: /\b(trade association|professional association|business association|industry association|non-?profit|not-for-profit|foundation|federation|society|international organi[sz]ation|labou?r union|standards organi[sz]ation)\b/i,
    schema: /^(NGO|NonprofitOrganization)$/,
  },
  {
    id: "ENGINEERING",
    label: "Engineering or consulting firm",
    hard: false,
    text: /\b(structural engineering|engineering (firm|consult\w*)|consulting engineers?|architecture firm)\b/i,
  },
  {
    id: "PLACE",
    label: "Place, landmark or estate",
    hard: true,
    text: /\b(mansion|historic (resort|site|house|estate)|landmark|national park|tourist attraction|museum)\b/i,
    schema: /^(Place|LandmarksOrHistoricalBuildings|TouristAttraction|Museum|Park)$/,
  },
];

export interface UnrelatedHit {
  kind: UnrelatedKind;
  /** Where it was seen: "domain .gov", "Wikidata: U.S. state", "site title". */
  where: string;
  match: string;
  /** 0–100: how sure the hit is. */
  strength: number;
}

export interface UnrelatedInput {
  domain?: string | null;
  /** Encyclopedic metadata: class labels, short description, industries. */
  classes?: string[];
  description?: string | null;
  industries?: string[];
  /** The site's own <title> / meta description / search title. */
  ownTitle?: string | null;
  ownDescription?: string | null;
  /** First sentences of an encyclopedic article or search snippet. */
  snippet?: string | null;
  name?: string | null;
  schemaTypes?: string[];
}

/** Every unrelated kind with evidence, strongest first. */
export function detectUnrelated(x: UnrelatedInput): UnrelatedHit[] {
  const hits: UnrelatedHit[] = [];
  const domain = (x.domain ?? "").toLowerCase();
  for (const kind of UNRELATED_KINDS) {
    const add = (where: string, match: string, strength: number) => {
      const prev = hits.find((h) => h.kind.id === kind.id);
      if (!prev) hits.push({ kind, where, match, strength });
      else if (strength > prev.strength) Object.assign(prev, { where, match, strength });
    };
    if (kind.domain && domain && kind.domain.test(domain)) add(`domain ${domain}`, domain, 98);
    for (const c of x.classes ?? []) {
      const m = c.match(kind.text);
      if (m) add(`classified as "${c}"`, m[0], 95);
    }
    for (const c of x.industries ?? []) {
      const m = c.match(kind.text);
      if (m) add(`industry "${c}"`, m[0], 90);
    }
    const d = x.description?.match(kind.text);
    if (d) add(`described as "${x.description}"`, d[0], 92);
    for (const t of x.schemaTypes ?? []) if (kind.schema?.test(t)) add(`schema.org type ${t}`, t, 90);
    const own = `${x.ownTitle ?? ""} \n ${x.ownDescription ?? ""}`;
    const o = own.match(kind.text);
    if (o) add(`site title/description says "${o[0]}"`, o[0], 70);
    const s = x.snippet?.match(kind.text);
    if (s) add(`summary mentions "${s[0]}"`, s[0], 60);
    const n = x.name?.match(kind.text);
    if (n) add(`name contains "${n[0]}"`, n[0], 75);
  }
  return hits.sort((a, b) => b.strength - a.strength);
}
