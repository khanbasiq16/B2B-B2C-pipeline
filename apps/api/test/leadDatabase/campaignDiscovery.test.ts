import { describe, expect, it } from "vitest";
import { campaignLocation } from "../../src/modules/leadDatabase/campaignDiscovery";

describe("campaign location → discovery location", () => {
  it("state and country", () => {
    expect(campaignLocation("Alabama, United States")).toEqual({ countryCode: "US", country: "United States", state: "Alabama", city: undefined });
  });
  it("city, state and country", () => {
    expect(campaignLocation("Austin, Texas, United States")).toMatchObject({ countryCode: "US", state: "Texas", city: "Austin" });
  });
  it("country only", () => {
    expect(campaignLocation("United States")).toMatchObject({ countryCode: "US", state: undefined, city: undefined });
  });
  it("no recognisable country keeps the place as a state", () => {
    expect(campaignLocation("Atlantis")).toMatchObject({ countryCode: undefined, state: "Atlantis" });
  });
  it("empty", () => {
    expect(campaignLocation("")).toBeNull();
  });
});

import { categoriesNamedIn } from "../../src/modules/leadDatabase/classification/taxonomy";

describe("campaign industry → business types for its discovery job", () => {
  it("'Roofing Contractors' asks for contractors only", () => {
    expect(categoriesNamedIn(["Roofing Contractors"])).toEqual(["CONTRACTOR"]);
  });
  it("a plain industry names no type (all related types stay allowed)", () => {
    expect(categoriesNamedIn(["Roofing"])).toEqual([]);
  });
});
