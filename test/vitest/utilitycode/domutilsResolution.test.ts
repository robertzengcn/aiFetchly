import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const loadDependency = createRequire(import.meta.url);
const cheerio: typeof import("cheerio") = loadDependency("cheerio");

describe("DOM selector compatibility", (): void => {
  it("supports the node guards used by css-select and cheerio-select", (): void => {
    const $ = cheerio.load("<ul><li>A</li><li class='item'>B</li></ul>");
    expect($("ul > li.item:first").text()).toBe("B");
    expect($("li").not(":first").text()).toBe("B");
    expect($("li").first().next().text()).toBe("B");
  });
});
