import { describe, expect, it } from "vitest";
import { contentProblems, msUntilSendWindow, timeZoneFor, warmupCap, withOptOutLine } from "../../src/modules/whatsapp/guardrails";

describe("WhatsApp sending guardrails (pure rules)", () => {
  it("warm-up: a new number starts small and reaches the configured cap after two weeks", () => {
    const linked = new Date("2026-12-01T00:00:00Z");
    const at = (days: number) => new Date(linked.getTime() + days * 86_400_000);
    expect(warmupCap(linked, at(0), 100, true).cap).toBe(10);
    expect(warmupCap(linked, at(4), 100, true).cap).toBe(25);
    expect(warmupCap(linked, at(10), 100, true).cap).toBe(50);
    expect(warmupCap(linked, at(14), 100, true).cap).toBe(100);
    expect(warmupCap(linked, at(0), 5, true).cap).toBe(5); // never above the configured maximum
    expect(warmupCap(linked, at(0), 100, false).cap).toBe(100);
  });

  it("local hours: uses the recipient's country time zone", () => {
    expect(timeZoneFor("+14155550101")).toBe("America/Chicago");
    expect(timeZoneFor("+923001234567")).toBe("Asia/Karachi");
    // 15:00 UTC = 20:00 in Karachi → outside 09:00-20:00, opens at 09:00 PKT = 04:00 UTC next day (13 h).
    const now = new Date("2026-12-20T15:00:00Z");
    expect(msUntilSendWindow("+923001234567", now, "09:00-20:00")).toBe(13 * 3_600_000);
    // 15:00 UTC = 09:00 in Chicago → inside.
    expect(msUntilSendWindow("+14155550101", now, "09:00-20:00")).toBe(0);
    expect(msUntilSendWindow("+923001234567", now, "")).toBe(0);
  });

  it("content: flags link shorteners, many links, shouting", () => {
    expect(contentProblems("Hi, see our site https://example.com")).toEqual([]);
    expect(contentProblems("see https://bit.ly/x")[0]).toMatch(/shortener/);
    expect(contentProblems("a http://a.com b http://b.com c http://c.com")[0]).toMatch(/3 links/);
    expect(contentProblems("HELLO THIS IS A LIMITED OFFER FOR YOUR BUSINESS BUY NOW TODAY")[0]).toMatch(/CAPITAL/);
  });

  it("every message tells people how to opt out", () => {
    expect(withOptOutLine("Hi there")).toMatch(/Hi there\n\nReply STOP/);
    expect(withOptOutLine("Hi. Reply STOP to opt out.")).toBe("Hi. Reply STOP to opt out.");
  });
});
