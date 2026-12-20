import { buildOverpassQuery } from "./src/modules/leadDatabase/sources/overpass.ts";
console.log(buildOverpassQuery({ keywords: ["Roofing Contractors"], category: "Roofing Contractors", industry: null, location: { countryCode: "US", country: "United States", state: "Alabama" }, requireWebsite: true } as any, 60));
