import { describe, expect, it } from "vitest";
import { isFreeMail, scoreMatch, socialKey } from "../../src/modules/discovery/identity/matching";

describe("identity matching", () => {
  it("same domain is a strong match → MERGE", () => {
    expect(scoreMatch({ domain: "acme.com" }, { domain: "ACME.com" }).decision).toBe("MERGE");
  });

  it("same business social profile + same phone → MERGE", () => {
    const r = scoreMatch(
      { domain: "acme.com", facebook: "https://www.facebook.com/AcmeRoofing/", phone: "+12145550123" },
      { domain: "acme-roofing.net", facebook: "https://m.facebook.com/acmeroofing", phone: "+12145550123" }
    );
    expect(r.signals.map((s) => s.signal).sort()).toEqual(["phone", "social"]);
    expect(r.decision).toBe("MERGE");
  });

  it("different domains with only the same phone → FLAG, never merged", () => {
    const r = scoreMatch({ domain: "a.com", phone: "+12145550123" }, { domain: "b.com", phone: "+12145550123" });
    expect(r).toMatchObject({ score: 30, decision: "FLAG" });
  });

  it("same business email + phone without a strong signal stays FLAG", () => {
    const r = scoreMatch(
      { domain: "a.com", email: "info@acme.com", phone: "+12145550123" },
      { domain: "b.com", email: "info@acme.com", phone: "+12145550123" }
    );
    expect(r.decision).toBe("FLAG");
  });

  it("a shared free-mail address or a similar name alone is not enough", () => {
    expect(scoreMatch({ email: "owner@gmail.com" }, { email: "owner@gmail.com" }).decision).toBe("NONE");
    expect(scoreMatch({ companyName: "Acme Roofing LLC" }, { companyName: "Acme Roofing" }).decision).toBe("NONE");
  });

  it("generic social pages are ignored", () => {
    expect(socialKey("https://facebook.com/")).toBeNull();
    expect(socialKey("https://facebook.com/pages")).toBeNull();
    expect(socialKey("https://www.instagram.com/acme/")).toBe("instagram.com/acme");
    expect(isFreeMail("x@Gmail.com")).toBe(true);
  });
});
