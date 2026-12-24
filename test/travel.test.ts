import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { clearCatalogueCache, fold } from "../src/travel/catalogue";
import { channelFor, CHANNEL_PATHS } from "../src/travel/channels";
import { clearDeviceCache, parseDevices } from "../src/travel/devices";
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
    countryName: "Japan", countryCode: "JP", region: "local", countrySlug: "japan",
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
  { countryName: "Europe", countryCode: "EU", region: "regional", countrySlug: "europe", packages: [pkg("esim-europe-30days-5gb-all", 30, 10, 5, [FR])] },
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

let requests: Request[] = [];
let apiStatus = 200;
beforeEach(() => {
  requests = [];
  apiStatus = 200;
  clearCatalogueCache();
  clearDeviceCache();
  vi.stubGlobal("fetch", async (input: Request) => {
    requests.push(input);
    const url = new URL(input.url);
    if (url.pathname === "/compatible-devices.md") return new Response(DEVICES);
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

  it("lists the same five read-only tools on every store's address", async () => {
    for (const path of Object.values(CHANNEL_PATHS)) {
      const res = await post(path, { jsonrpc: "2.0", id: 1, method: "tools/list" });
      const { tools } = ((await res.json()) as any).result;
      expect(tools.map((t: any) => t.name)).toEqual(travelTools.map((t) => t.name));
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
    expect((await get("/.well-known/google-connected-apps", {})).status).toBe(404);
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
  it("has no purchase link or buying prompt in any result", async () => {
    for (const [name, args] of [
      ["search_travel_esims", { countries: ["Japan"], limit: 15 }],
      ["get_travel_esim", { plan_id: "esim-japan-15days-10gb-all" }],
      ["list_esim_destinations", {}],
      ["get_esim_setup_steps", {}],
    ] as const) {
      const { raw } = await call(name, args, "/travel/v1/chatgpt");
      expect(raw).not.toMatch(/getroamify\.com\/[a-z]{2}\/esim\/|utm_|checkout|To buy/i);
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
