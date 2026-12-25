import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { omittedTools, PARTNER_PLUGIN_HOST } from "../src/partner-plugin";
import { allTools } from "../src/server";
import { travelTools } from "../src/travel/tools";

const load = (folder: string) => {
  const dir = new URL(`../marketplace/${folder}/`, import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL("plugin.json", dir), "utf8"));
  const mcp = JSON.parse(readFileSync(new URL("mcp.json", dir), "utf8"));
  return { dir, manifest, openai: manifest.extensions["com.openai"], servers: Object.values(mcp.mcpServers) as any[] };
};

const roamify = load("openai");
const partner = load("openai-partner");

/** Contrast against another color, from WCAG. */
function contrast(a: string, b: string): number {
  const light = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Limits from https://developers.openai.com/plugins/deploy/submission, read 2026-12-24. */
describe.each([
  ["Roamify", roamify, travelTools.map((t) => t.name)],
  ["Roamify Partner", partner, allTools.map((t) => t.name).filter((n) => !omittedTools(PARTNER_PLUGIN_HOST).has(n))],
])("ChatGPT plugin package: %s", (name, { dir, manifest, openai, servers }, tools) => {
  it("meets the listing limits", () => {
    const i = openai.interface;
    expect(manifest.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(i.displayName).toBe(name);
    expect(i.displayName.length).toBeLessThanOrEqual(30);
    expect(i.developerName).toBe("Roamify");
    expect(i.shortDescription.length).toBeLessThanOrEqual(30);
    expect(i.longDescription.length).toBeLessThanOrEqual(4000);
    expect(i.capabilities.length).toBeLessThanOrEqual(20);
    for (const c of i.capabilities) expect(c.length).toBeLessThanOrEqual(120);
    expect(i.defaultPrompt.length).toBeLessThanOrEqual(3);
    for (const prompt of i.defaultPrompt) expect(prompt.length).toBeLessThanOrEqual(128);
    for (const key of ["websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"]) expect(i[key]).toMatch(/^https:\/\//);
    for (const key of ["logo", "composerIcon"]) expect(existsSync(new URL(i[key], dir))).toBe(true);
    expect(contrast(i.brandColor, "#ffffff")).toBeGreaterThanOrEqual(2);
    expect(contrast(i.brandColorDark, "#212121")).toBeGreaterThanOrEqual(2);
  });

  it("has five positive and three negative cases that name real tools", () => {
    const { positive, negative } = openai.review.test_cases;
    expect(positive).toHaveLength(5);
    expect(negative).toHaveLength(3);
    for (const c of positive) for (const tool of c.tools_triggered.split(", ")) expect(tools).toContain(tool);
  });

  it("names one server, and leaves reviewer sign-ins out of the package", () => {
    expect(servers).toHaveLength(1);
    expect(JSON.stringify(manifest)).not.toMatch(/test_credentials|reviewer_instructions/);
  });

  it("uses no em or en dashes", () => {
    expect(JSON.stringify(manifest)).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("ChatGPT plugin addresses", () => {
  it("sends travellers to the ChatGPT address with no sign-in", () => {
    expect(roamify.servers[0].url).toBe("https://mcp.roamify.io/travel/v1/chatgpt");
    expect(roamify.servers[0].extensions["com.openai"].auth.type).toBe("none");
    expect(roamify.openai.review.commerce).toBe(false);
  });

  it("sends partners to /mcp on the partner hostname, with sign-in there", () => {
    const origin = `https://${PARTNER_PLUGIN_HOST}`;
    expect(partner.servers[0].url).toBe(`${origin}/mcp`);
    expect(partner.servers[0].extensions["com.openai"].auth).toEqual({
      type: "oauth",
      authorizationUrl: `${origin}/authorize`,
      tokenUrl: `${origin}/oauth/token`,
      registrationUrl: `${origin}/oauth/register`,
      client: { mode: "dcr" },
    });
  });
});
