import type { Cheerio, CheerioAPI } from "cheerio";
import type { AnyNode } from "domhandler";

const NON_VISIBLE = "script, style, noscript, template, svg, iframe";

/**
 * Visible text of an element with every text node separated by a space.
 * cheerio's .text() concatenates adjacent elements ("info@acme.com" +
 * "Call us" → "info@acme.comCall us"), which corrupts emails and phones.
 */
export function visibleText($: CheerioAPI, root?: Cheerio<AnyNode>): string {
  const scope = (root ?? $("body")).clone();
  scope.find(NON_VISIBLE).remove();
  const parts: string[] = [];
  scope
    .find("*")
    .addBack()
    .contents()
    .each((_, n) => {
      if (n.type === "text") parts.push($(n).text());
    });
  return parts.join(" ").replace(/\s+/g, " ").trim();
}
