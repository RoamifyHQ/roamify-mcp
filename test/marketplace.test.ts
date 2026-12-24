import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { travelTools } from "../src/travel/tools";

const dir = new URL("../marketplace/openai/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("plugin.json", dir), "utf8"));
const mcp = JSON.parse(readFileSync(new URL("mcp.json", dir), "utf8"));
const openai = manifest.extensions["com.openai"];

/** Limits from https://developers.openai.com/plugins/deploy/submission, read 2026-12-23. */
describe("ChatGPT plugin package", () => {
  it("meets the listing limits", () => {
    const i = openai.interface;
    expect(manifest.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(i.displayName.length).toBeLessThanOrEqual(30);
    expect(i.shortDescription.length).toBeLessThanOrEqual(30);
    expect(i.longDescription.length).toBeLessThanOrEqual(4000);
    expect(i.defaultPrompt.length).toBeLessThanOrEqual(3);
    for (const prompt of i.defaultPrompt) expect(prompt.length).toBeLessThanOrEqual(128);
    for (const key of ["websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"]) expect(i[key]).toMatch(/^https:\/\//);
    for (const key of ["logo", "composerIcon"]) expect(existsSync(new URL(i[key], dir))).toBe(true);
  });

  it("has five positive and three negative cases that name real tools", () => {
    const { positive, negative } = openai.review.test_cases;
    expect(positive).toHaveLength(5);
    expect(negative).toHaveLength(3);
    const names = new Set(travelTools.map((t) => t.name));
    for (const c of positive) for (const tool of c.tools_triggered.split(", ")) expect(names.has(tool)).toBe(true);
  });

  it("points at the ChatGPT address with no sign-in, and declares no commerce", () => {
    expect(Object.values(mcp.mcpServers)).toHaveLength(1);
    expect(mcp.mcpServers.roamify.url).toBe("https://mcp.roamify.io/travel/v1/chatgpt");
    expect(mcp.mcpServers.roamify.extensions["com.openai"].auth.type).toBe("none");
    expect(openai.review.commerce).toBe(false);
  });

  it("uses no em or en dashes", () => {
    expect(JSON.stringify(manifest)).not.toMatch(/[\u2013\u2014]/);
  });
});
