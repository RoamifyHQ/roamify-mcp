import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { PARTNER_PLUGIN_HOST } from "../src/partner-plugin";
import { memoryRedis } from "../src/memory-redis";
import { redisKv } from "../src/redis-kv";
import { clearCatalogueCache, fold } from "../src/travel/catalogue";
import { CARDS_URI } from "../src/travel/cards";
import { channelFor, CHANNEL_PATHS } from "../src/travel/channels";
import { clearDeviceCache, parseDevices } from "../src/travel/devices";
import { allTools } from "../src/server";
import { travelTools } from "../src/travel/tools";

const ORIGIN = "https://mcp.roamify.io";
const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext;

const JP = { code: "JP", name: "Japan", carriers: ["KDDI"], networks: ["4G", "5G"] };
const KR = { code: "KR", name: "South Korea", carriers: ["SKT"], networks: ["5G"] };
const FR = { code: "FR", name: "France", carriers: ["Orange"], networks: ["5G"] };

function pkg(id: string, validity: number, price: number, gb: number | null, signals: unknown[], extra = {}) {
  return {
    id,
    price,
    validity,
    dataAmount: gb === null ? 9007199254740991 : gb * 1024,
    dataUnit: "MB",
    data: gb === null ? "Unlimited Data" : `${gb} GB`,
    isUnlimited: gb === null,
    isActivated: true,
    withKyc: false,
    withTopUp: false,
    withHotspot: true,
    withSMS: false,
    withCall: false,
    smsLabel: "",
    callLabel: "",
    prices: { USD: price, EUR: Math.round(price * 90) / 100 },
    signals,
    // The API sends the same made-up throttle for every unlimited plan; it must never be shown.
    withThrottle: gb === null,
    throttle: { throttleSpeed: 5120, throttleSpeedUnit: "MB" },
    planLink: "https://www.getroamify.com/esim/japan/x/",
    ...extra,
  };
}

const CATALOGUE = [
  {
    id: "japan-esims", countryName: "Japan", countryCode: "JP", region: "local", countrySlug: "japan",
    packages: [
      pkg("esim-japan-7days-1gb-all", 7, 3, 1, [JP]),
      pkg("esim-japan-15days-10gb-all", 15, 12, 10, [JP]),
      pkg("esim-japan-10days-unlimited-all", 10, 20, null, [JP]),
      pkg("esim-japan-7days-3gb-calls-all", 7, 9, 3, [JP], { withCall: true, callLabel: "30 mins", withHotspot: false }),
      pkg("esim-japan-off", 7, 1, 1, [JP], { isActivated: false }),
      pkg("esim-japan-free", 7, 0, 1, [JP]),
    ],
  },
  { countryName: "South Korea", countryCode: "KR", region: "local", countrySlug: "south-korea", packages: [pkg("esim-south-korea-7days-1gb-all", 7, 2, 1, [KR])] },
  { countryName: "Asia", countryCode: "ASA", region: "regional", countrySlug: "asia", packages: [pkg("esim-asia-30days-5gb-all", 30, 15, 5, [JP, KR])] },
  { id: "europe-esims", countryName: "Europe", countryCode: "EU", region: "regional", countrySlug: "europe", packages: [pkg("esim-europe-30days-5gb-all", 30, 10, 5, [FR], { withTopUp: true })] },
  { countryName: "Europe Lite", countryCode: "EUL", region: "regional", countrySlug: "europe-lite", packages: [pkg("esim-europe-lite-7days-1gb-all", 7, 2.5, 1, [FR])] },
  { countryName: "Global", countryCode: "GLO", region: "global", countrySlug: "global", packages: [pkg("esim-global-30days-1gb-all", 30, 9, 1, [JP, KR, FR])] },
];

const DEVICES = `# eSIM compatible devices

## How to check a phone

- Dial *#06# on your phone and make sure EID exists.
- Devices from China & HK does not support eSIM!

## Apple

- iPad 7th or later generation (tablet)
- iPhone 13 / iPhone 13 mini / iPhone 13 Pro (smartphone)

## Honor

- Honor 90 (dual SIM) (smartphone)
`;

const ICCID = "8944500102198765432";
const TOP_UPS = [
  { id: "a", name: "10 GB - 30 Days", day: 30, price: 5.97, isActivated: true, isUnlimited: false, dataAmount: 10240, provider: "hidden", apnPassword: "hidden" },
  { id: "b", name: "1 GB - 7 Days", day: 7, price: 0.97, isActivated: true, isUnlimited: false, dataAmount: 1024 },
  { id: "c", name: "Unlimited Data - 1 Days", day: 1, price: 2.47, isActivated: true, isUnlimited: true, dataAmount: 9007199254740991 },
  { id: "d", name: "Off", day: 1, price: 1, isActivated: false, isUnlimited: false, dataAmount: 1024 },
];

let requests: Request[] = [];
let apiStatus = 200;
/** What the website answers for the eSIM's usage; undefined is its error for an unknown number. */
let usage: object | undefined;
let topUps: object | undefined;
beforeEach(() => {
  requests = [];
  apiStatus = 200;
  usage = undefined;
  topUps = { id: "europe-esims-top-up", options: TOP_UPS };
  clearCatalogueCache();
  clearDeviceCache();
  vi.stubGlobal("fetch", async (input: Request) => {
    requests.push(input);
    const url = new URL(input.url);
    if (url.pathname === "/compatible-devices.md") return new Response(DEVICES);
    if (url.origin === "https://www.getroamify.com" && url.pathname.startsWith("/api/")) {
      const known =
        url.pathname === "/api/bundles/usage/" && url.searchParams.get("iccid") === ICCID
          ? usage
          : url.pathname === "/api/products/esims/topups/" && url.searchParams.get("productId") === "europe-esims" && url.searchParams.get("optionId") === "esim-europe-30days-5gb-all"
            ? topUps
            : undefined;
      return known ? Response.json(known) : new Response("Internal Server Error", { status: 500 });
    }
    if (url.host !== "api.getroamify.com" || url.pathname !== "/api/esim/generic/packages") return new Response(null, { status: 404 });
    if (apiStatus !== 200) return Response.json({ message: "secret upstream detail" }, { status: apiStatus });
    const q = url.searchParams;
    // Like the real API: an id on its own finds nothing when the destination's name has more than one word.
    const idOnly = q.get("packageId") !== "none" && q.get("packageId") && !q.get("countryCode");
    const packages = CATALOGUE.filter((d) => {
      if (idOnly && d.countrySlug.includes("-")) return false;
      if (q.get("countryCode")) return d.countryCode === q.get("countryCode");
      if (q.get("code")) return (d.packages[0].signals as { code: string }[]).some((s) => s.code === q.get("code"));
      return true;
    }).map((d) => ({ ...d, packages: q.get("packageId") ? d.packages.filter((p) => p.id === q.get("packageId")) : d.packages }));
    return Response.json({ status: "success", data: { packages } });
  });
});
afterEach(() => vi.unstubAllGlobals());

async function post(path: string, body: unknown, env: object = {}) {
  return worker.fetch(
    new Request(`${ORIGIN}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    env as never,
    ctx,
  );
}
async function call(name: string, args: object, path = "/travel/v1") {
  const res = await post(path, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  expect(res.status).toBe(200);
  const { result } = (await res.json()) as { result: { content: { text: string }[]; isError?: boolean } };
  const raw = result.content[0].text;
  return { raw, isError: result.isError === true, data: result.isError ? undefined : JSON.parse(raw) };
}

describe("traveller app: connection", () => {
  it("answers without sign-in, and never sends credentials upstream", async () => {
    const res = await post("/travel/v1", {
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).result.serverInfo.name).toBe("roamify-travel");
    await call("search_travel_esims", { countries: ["Japan"] });
    expect(requests.every((r) => !r.headers.has("authorization"))).toBe(true);
  });

  it("lists the same read-only tools on every store's address, except Claude's while it is in review", async () => {
    const submitted = ["search_travel_esims", "get_travel_esim", "list_esim_destinations", "check_esim_device", "get_esim_setup_steps"];
    for (const [id, path] of Object.entries(CHANNEL_PATHS)) {
      const res = await post(path, { jsonrpc: "2.0", id: 1, method: "tools/list" });
      const { tools } = ((await res.json()) as any).result;
      expect(tools.map((t: any) => t.name)).toEqual(id === "claude" ? submitted : travelTools.map((t) => t.name));
      for (const t of tools) {
        expect(t.annotations).toMatchObject({ title: t.title, readOnlyHint: true, destructiveHint: false, openWorldHint: false });
        expect(t.name.length).toBeLessThanOrEqual(64);
        expect(t.inputSchema.additionalProperties).toBe(false);
      }
    }
  });

  it("rejects other paths and methods, and keeps the partner server behind sign-in", async () => {
    expect((await post("/travel/v1/nope", {})).status).toBe(404);
    expect((await post("/travel/v1/constructor", {})).status).toBe(404);
    expect((await post("/travel/v2", {})).status).toBe(404);
    expect((await worker.fetch(new Request(`${ORIGIN}/travel/v1`), {} as never, ctx)).status).toBe(405);
    expect(channelFor("/travel/v1/claude/")?.id).toBe("claude");
    expect((await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
  });

  it("serves the domain check files", async () => {
    const get = (path: string, env: object) => worker.fetch(new Request(`${ORIGIN}${path}`), env as never, ctx);
    const openai = await get("/.well-known/openai-apps-challenge", { OPENAI_APPS_CHALLENGE: "abc123\n" });
    expect(await openai.text()).toBe("abc123");
    expect(openai.headers.get("content-type")).toContain("text/plain");
    const google = await get("/.well-known/google-connected-apps", { GOOGLE_CONNECTED_APPS_TOKENS: "t1, t2" });
    expect(await google.json()).toEqual({ verification_tokens: ["t1", "t2"] });
    // The portal's token is built in; the variable replaces it.
    expect(await (await get("/.well-known/openai-apps-challenge", {})).text()).toMatch(/^[\w-]{43}$/);
    // OpenAI checks one plugin per hostname, so the partner plugin's token is only on its own hostname.
    const partner = (env: object) => worker.fetch(new Request(`https://${PARTNER_PLUGIN_HOST}/.well-known/openai-apps-challenge`), env as never, ctx);
    expect(await (await partner({ OPENAI_PARTNER_APPS_CHALLENGE: "partner1", OPENAI_APPS_CHALLENGE: "abc123" })).text()).toBe("partner1");
    const [own, other] = [await (await partner({})).text(), await (await get("/.well-known/openai-apps-challenge", {})).text()];
    expect(own).toMatch(/^[\w-]{43}$/);
    expect(own).not.toBe(other);
    expect((await get("/.well-known/google-connected-apps", {})).status).toBe(404);
    // Muse reads one file: its name is the token, and it holds nothing else.
    const token = "1f9d2114f582cb325b2059a3ffaef463f2da4ce8c83faa0af726730cbf0be222";
    const muse = await get(`/.well-known/muse-challenge/${token}`, {});
    expect(muse.status).toBe(200);
    expect(await muse.text()).toBe(`muse-challenge=${token}`);
    expect(muse.headers.get("content-type")).toContain("text/plain");
    expect((await get("/.well-known/muse-challenge/other", {})).status).toBe(404);
  });
});

describe("traveller app: search", () => {
  it("returns the cheapest plans first with retail prices, networks and a link", async () => {
    const { data } = await call("search_travel_esims", { countries: ["japan"] }, "/travel/v1/claude");
    expect(data.plans.map((p: any) => p.price_usd)).toEqual([3, 9, 9, 12, 15]);
    expect(data.plans_found).toBe(6);
    expect(data.plans[0]).toMatchObject({
      plan_id: "esim-japan-7days-1gb-all", name: "Japan eSIM, 1 GB, 7 days", covers: "Japan", hotspot: true, networks: { Japan: "KDDI 4G/5G" },
    });
    expect(data.plans[0].link).toBe(
      "https://www.getroamify.com/en/esim/japan/esim-japan-7days-1gb-all/?utm_source=claude&utm_medium=ai_app",
    );
  });

  it("applies trip length, data, hotspot, calls and price", async () => {
    const ids = async (args: object) =>
      (await call("search_travel_esims", { countries: ["JP"], ...args })).data.plans.map((p: any) => p.plan_id);
    expect(await ids({ days: 10, data_gb: 5 })).toEqual(["esim-japan-15days-10gb-all", "esim-asia-30days-5gb-all", "esim-japan-10days-unlimited-all"]);
    expect(await ids({ calls: true })).toEqual(["esim-japan-7days-3gb-calls-all"]);
    expect(await ids({ hotspot: true, max_price_usd: 9 })).toEqual(["esim-japan-7days-1gb-all", "esim-global-30days-1gb-all"]);
    expect(await ids({ unlimited_only: true })).toEqual(["esim-japan-10days-unlimited-all"]);
    expect((await ids({ sort: "price_per_gb" }))[0]).toBe("esim-japan-15days-10gb-all");
    expect((await ids({ sort: "most_data" }))[0]).toBe("esim-japan-10days-unlimited-all");
  });

  it("returns only plans that cover every country of a trip", async () => {
    const { data } = await call("search_travel_esims", { countries: ["Japan", "Korea"] });
    expect(data.plans.map((p: any) => p.plan_id)).toEqual(["esim-global-30days-1gb-all", "esim-asia-30days-5gb-all"]);
    expect(Object.keys(data.plans[0].networks)).toEqual(["Japan", "South Korea"]);
  });

  it("searches a region with its variants, but not mixed with countries", async () => {
    const { data } = await call("search_travel_esims", { countries: ["Europe"] });
    expect(data.plans.map((p: any) => p.plan_id)).toEqual(["esim-europe-lite-7days-1gb-all", "esim-europe-30days-5gb-all"]);
    // Networks are listed once per product, not repeated on each plan.
    expect(data.networks_by_product).toEqual({ "Europe Lite": { France: "Orange 5G" }, Europe: { France: "Orange 5G" } });
    expect(data.plans.every((p: any) => p.networks === undefined)).toBe(true);
    expect((await call("search_travel_esims", { countries: ["Europe", "Japan"] })).isError).toBe(true);
  });

  it("says what went wrong when nothing fits", async () => {
    const none = await call("search_travel_esims", { countries: ["JP"], days: 60 });
    expect(none.data.plans).toEqual([]);
    expect(none.data.note).toContain("longest lasts 30 days");
    expect((await call("search_travel_esims", { countries: ["Brazil"] })).data.note).toContain("no plan on sale for Brazil");
    expect((await call("search_travel_esims", { countries: ["Atlantis"] })).raw).toContain('"Atlantis" is not a country or region');
    expect((await call("search_travel_esims", { countries: [] })).isError).toBe(true);
    expect((await call("search_travel_esims", { countries: ["JP"], card: "4111" })).raw).toBe("Unknown input: card");
  });

  it("adds another currency when the catalogue has it", async () => {
    const eur = await call("search_travel_esims", { countries: ["JP"], currency: "eur" });
    expect(eur.data.plans[0]).toMatchObject({ price_usd: 3, price_eur: 2.7 });
    const zzz = await call("search_travel_esims", { countries: ["JP"], currency: "XXX" });
    expect(zzz.data.notes.join(" ")).toContain("not available in XXX");
  });

  it("never shows the feed's placeholder throttle speed", async () => {
    const { raw } = await call("search_travel_esims", { countries: ["JP"], unlimited_only: true });
    expect(raw).not.toContain("5120");
    expect(raw).toContain("can slow down after heavy use");
  });

  it("reads the catalogue once for repeated searches, and retries after a failure without leaking details", async () => {
    await call("search_travel_esims", { countries: ["JP"] });
    await call("search_travel_esims", { countries: ["Japan"], days: 7 });
    expect(requests).toHaveLength(1);
    clearCatalogueCache();
    apiStatus = 500;
    const failed = await call("search_travel_esims", { countries: ["JP"] });
    expect(failed.isError).toBe(true);
    expect(failed.raw).not.toContain("secret upstream detail");
    apiStatus = 200;
    expect((await call("search_travel_esims", { countries: ["JP"] })).isError).toBe(false);
  });
});

describe("traveller app: ChatGPT address", () => {
  const PATH = "/travel/v1/chatgpt";
  const request = async (path: string, method: string, params: object = {}) =>
    (await (await post(path, { jsonrpc: "2.0", id: 1, method, params })).json()) as any;

  it("links to plan pages, never to a cart or checkout", async () => {
    const { raw, data } = await call("search_travel_esims", { countries: ["Japan"], limit: 15 }, PATH);
    for (const plan of data.plans) expect(plan.link).toMatch(/^https:\/\/www\.getroamify\.com\/en\/esim\/[a-z-]+\/[a-z0-9-]+\/\?utm_source=chatgpt&utm_medium=ai_app$/);
    expect(raw).not.toMatch(/checkout|\/cart/i);
  });

  it("ties the two plan tools to the cards, and no other tool", async () => {
    const { result } = await request(PATH, "tools/list");
    const withCards = result.tools.filter((t: any) => t._meta?.ui?.resourceUri === CARDS_URI);
    expect(withCards.map((t: any) => t.name)).toEqual(["search_travel_esims", "get_travel_esim"]);
    for (const t of withCards) expect(t._meta["openai/outputTemplate"]).toBe(CARDS_URI);
    expect(withCards[0].inputSchema.properties.limit.maximum).toBe(8);
  });

  it("serves the cards with only Roamify's image host allowed", async () => {
    const listed = (await request(PATH, "resources/list")).result.resources;
    expect(listed.map((r: any) => r.uri)).toEqual([CARDS_URI]);
    const [page] = (await request(PATH, "resources/read", { uri: CARDS_URI })).result.contents;
    expect(page.mimeType).toBe("text/html;profile=mcp-app");
    expect(page._meta.ui).toEqual({
      prefersBorder: false,
      domain: ORIGIN,
      csp: { connectDomains: [], resourceDomains: ["https://imagedelivery.net"] },
    });
    // Everything is in the page itself: no script, style or font from elsewhere.
    expect(page.text).not.toMatch(/<script[^>]+src|<link|@import|innerHTML/);
    expect((await request(PATH, "resources/read", { uri: "ui://other" })).error).toBeDefined();
  });

  it("gives the cards the same plans as the text, plus a flag for each", async () => {
    const { result } = await request(PATH, "tools/call", { name: "search_travel_esims", arguments: { countries: ["Japan"] } });
    expect(JSON.parse(result.content[0].text)).toEqual(JSON.parse(JSON.stringify(result.structuredContent)));
    const { flags } = result._meta["roamify/cards"];
    expect(Object.keys(flags).sort()).toEqual(result.structuredContent.plans.map((p: any) => p.plan_id).sort());
    expect(flags["esim-japan-7days-1gb-all"]).toMatch(/^https:\/\/imagedelivery\.net\/[^/]+\/countries\/flags\/japan\/public$/);
    const one = (await request(PATH, "tools/call", { name: "get_travel_esim", arguments: { plan_id: "esim-asia-30days-5gb-all" } })).result;
    expect(one.structuredContent.plan_id).toBe("esim-asia-30days-5gb-all");
    expect(Object.keys(one._meta["roamify/cards"].flags)).toEqual(["esim-asia-30days-5gb-all"]);
  });

  it("leaves the other stores as they were reviewed", async () => {
    for (const path of ["/travel/v1", "/travel/v1/claude", "/travel/v1/gemini", "/travel/v1/muse"]) {
      const { result } = await request(path, "tools/list");
      for (const t of result.tools) expect(t._meta).toBeUndefined();
      expect(result.tools[0].inputSchema.properties.limit.maximum).toBe(15);
      const answer = (await request(path, "tools/call", { name: "search_travel_esims", arguments: { countries: ["Japan"] } })).result;
      expect(answer.structuredContent).toBeUndefined();
      expect((await request(path, "resources/list")).error).toBeDefined();
    }
  });
});

describe("traveller app: other tools", () => {
  it("describes one plan with its full coverage", async () => {
    const { data } = await call("get_travel_esim", { plan_id: "esim-asia-30days-5gb-all" });
    expect(data.coverage).toEqual(["Japan: KDDI 4G/5G", "South Korea: SKT 5G"]);
    for (const id of ["esim-south-korea-7days-1gb-all", "esim-europe-lite-7days-1gb-all"]) {
      expect((await call("get_travel_esim", { plan_id: id })).data.plan_id).toBe(id);
    }
    expect((await call("get_travel_esim", { plan_id: "esim-none" })).raw).toContain("No plan on sale");
    expect((await call("get_travel_esim", { plan_id: "../../x" })).isError).toBe(true);
  });

  it("lists destinations by type and name", async () => {
    const { data } = await call("list_esim_destinations", {});
    expect(data).toMatchObject({ destinations_found: 6, countries_and_territories: ["Japan", "South Korea"], regions: ["Asia", "Europe", "Europe Lite"], global: ["Global"] });
    expect((await call("list_esim_destinations", { name: "kor" })).data.countries_and_territories).toEqual(["South Korea"]);
  });

  it("checks devices, and does not say no to a generation it cannot compare", async () => {
    expect((await call("check_esim_device", { device: "iphone 13 mini" })).data.result).toBe("listed");
    expect((await call("check_esim_device", { device: "iPad 10th generation" })).data.result).toBe("check_generation");
    const missing = (await call("check_esim_device", { device: "iPhone 8" })).data;
    expect(missing.result).toBe("not_found");
    expect(missing.explanation).toContain("does not prove");
    expect(parseDevices(DEVICES).map((d) => d.model)).toEqual([
      "iPad 7th or later generation", "iPhone 13 / iPhone 13 mini / iPhone 13 Pro", "Honor 90 (dual SIM)",
    ]);
  });

  it("gives setup steps for the asked phone", async () => {
    const { data } = await call("get_esim_setup_steps", { device_type: "iphone" });
    expect(data.install.join(" ")).toContain("Add eSIM");
    expect(data.install.join(" ")).not.toContain("Android");
  });

  it("uses no em or en dashes in anything a traveller or reviewer reads", async () => {
    expect(JSON.stringify(travelTools.map(({ run: _, ...t }) => t))).not.toMatch(/[\u2013\u2014]/);
    expect((await call("get_esim_setup_steps", {})).raw).not.toMatch(/[\u2013\u2014]/);
    expect(fold("Türkiye")).toBe("turkiye");
  });
});

describe("traveller app: an eSIM someone already has", () => {
  const gb = (n: number) => n * 1024;
  const later = () => Math.floor(Date.now() / 1000) + 5 * 86_400;

  it("gives the data left from the eSIM's number alone, without sign-in", async () => {
    usage = { start: 1, end: later(), status: "ACTIVATED", allowedData: gb(10), remainingData: 4710, allowedSms: 0, allowedVoice: 0 };
    const { data, raw } = await call("check_esim_usage", { iccid: "8944 5001 0219 8765 432" });
    expect(data).toMatchObject({ esim: "Ending in 5432", state: "active", data_left: "4.6 GB", data_in_plan: "10 GB" });
    expect(data.ends).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d UTC$/);
    expect(data).not.toHaveProperty("calls_left");
    expect(raw).not.toContain(ICCID);
    expect(requests.every((r) => !r.headers.has("authorization"))).toBe(true);
  });

  it("returns figures only, whatever else the website sends", async () => {
    usage = { end: later(), status: "INSTALLED", allowedData: gb(1), remainingData: 100, userId: "u-secret", lpaCode: "LPA:secret", orderId: "o-secret", pin: "0000-secret" };
    const { raw } = await call("check_esim_usage", { iccid: ICCID });
    expect(raw).not.toMatch(/secret/);
  });

  it("says what to do when data has run out, the eSIM ended, was deleted or is not installed", async () => {
    usage = { end: later(), status: "ACTIVATED", allowedData: gb(1), remainingData: 0 };
    let { data } = await call("check_esim_usage", { iccid: ICCID });
    expect(data.data_left).toBe("0 MB");
    expect(data.next_steps[0]).toContain("used all its data");

    usage = { end: 1_700_000_000, status: "ACTIVATED", allowedData: gb(1), remainingData: 500 };
    ({ data } = await call("check_esim_usage", { iccid: ICCID }));
    expect(data.state).toBe("ended");
    expect(data).not.toHaveProperty("data_left");

    usage = { end: later(), status: "DELETED", allowedData: gb(1), remainingData: 500 };
    ({ data } = await call("check_esim_usage", { iccid: ICCID }));
    expect(data.next_steps[0]).toContain("cannot be installed again");

    usage = { end: -1, status: "NEW", allowedData: gb(1), remainingData: gb(1) };
    ({ data } = await call("check_esim_usage", { iccid: ICCID }));
    expect(data.state).toBe("not installed");
    expect(data).not.toHaveProperty("ends");
    expect(data.next_steps[0]).toContain("get_esim_setup_steps");
  });

  it("says the state is not known rather than leaving it out", async () => {
    for (const status of ["UNKNOWN", "SOMETHING_NEW", undefined]) {
      usage = { end: later(), status, allowedData: gb(5), remainingData: gb(2) };
      const { data } = await call("check_esim_usage", { iccid: ICCID });
      expect(data).toMatchObject({ state: "not known", data_left: "2 GB" });
      expect(data.next_steps.join(" ")).toContain("contact Roamify support");
    }
    usage = { end: -1, status: "READY", allowedData: gb(5), remainingData: gb(5) };
    expect((await call("check_esim_usage", { iccid: ICCID })).data.state).toBe("not installed");
  });

  it("handles unlimited data, calls and texts, and an eSIM without figures yet", async () => {
    const all = Number.MAX_SAFE_INTEGER;
    usage = { end: later(), status: "ACTIVATED", allowedData: all, remainingData: all, allowedVoice: 30, remainingVoice: 12, allowedSms: all, remainingSms: all };
    let { data } = await call("check_esim_usage", { iccid: ICCID });
    expect(data).toMatchObject({ data_left: "Unlimited", calls_left: "12 of 30 minutes", texts_left: "Unlimited texts" });
    expect(data).not.toHaveProperty("data_in_plan");

    usage = { message: "ESIM not ready", code: "x" };
    ({ data } = await call("check_esim_usage", { iccid: ICCID }));
    expect(data.data_left).toBe("Not known yet");
  });

  it("refuses something that is not an eSIM number before asking anyone, and explains an unknown one", async () => {
    for (const iccid of ["12345678901234567890", "89445001021987", "my japan esim please", "8944500102198765432&userId=x"]) {
      const { isError, raw } = await call("check_esim_usage", { iccid });
      expect(isError).toBe(true);
      expect(raw).toContain("not an eSIM number");
    }
    expect(requests).toHaveLength(0);
    const { isError, raw } = await call("check_esim_usage", { iccid: "8944500102190000000" });
    expect(isError).toBe(true);
    expect(raw).toContain("no answer for that eSIM number");
    expect(raw).not.toMatch(/500|Internal/);
  });

  it("lists the top-ups for a plan, cheapest first, and links to the dashboard", async () => {
    const plan_id = "esim-europe-30days-5gb-all";
    const { data, raw } = await call("find_esim_top_ups", { plan_id });
    expect(data).toMatchObject({ plan: "Europe eSIM, 5 GB, 30 days", can_top_up: true });
    expect(data.top_ups).toEqual([
      { data: "1 GB", days: 7, price_usd: 0.97 },
      { data: "Unlimited", days: 1, price_usd: 2.47 },
      { data: "10 GB", days: 30, price_usd: 5.97 },
    ]);
    expect(data.manage).toContain("getroamify.com/en/dashboard/esims/");
    expect(raw).not.toContain("hidden");

    const chatgpt = await call("find_esim_top_ups", { plan_id }, "/travel/v1/chatgpt");
    expect(chatgpt.data.manage).toBe("https://www.getroamify.com/en/dashboard/esims/?utm_source=chatgpt&utm_medium=ai_app");
    expect(chatgpt.data.top_ups).toHaveLength(3);
  });

  it("says so when a plan takes no top-ups, and does not call a failure 'none'", async () => {
    const { data } = await call("find_esim_top_ups", { plan_id: "esim-japan-7days-1gb-all" });
    expect(data).toMatchObject({ can_top_up: false, top_ups: [] });
    topUps = undefined;
    const failed = await call("find_esim_top_ups", { plan_id: "esim-europe-30days-5gb-all" });
    expect(failed.isError).toBe(true);
    expect(failed.raw).toContain("did not answer");
  });
});

describe("traveller app and partner server stay apart", () => {
  const rpc = (method: string, params: object = {}) => ({ jsonrpc: "2.0", id: 1, method, params });

  it("shares no tool name", () => {
    const partner = new Set(allTools.map((t) => t.name));
    expect(travelTools.filter((t) => partner.has(t.name))).toEqual([]);
  });

  it("does not run a partner tool on /travel, even with a partner token, and never passes the token on", async () => {
    const res = await worker.fetch(
      new Request(`${ORIGIN}/travel/v1`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer rmf_live_partner_token" },
        body: JSON.stringify(rpc("tools/call", { name: "get_balance", arguments: {} })),
      }),
      {} as never,
      ctx,
    );
    expect(((await res.json()) as any).result).toMatchObject({ isError: true, content: [{ text: "Unknown tool: get_balance" }] });
    expect(requests).toHaveLength(0);
  });

  it("still asks for a partner sign-in on /mcp", async () => {
    const res = await post("/mcp", rpc("tools/call", { name: "search_travel_esims", arguments: { countries: ["Japan"] } }), { OAUTH_KV: redisKv(memoryRedis()) });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource/mcp");
  });
});
