import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { allTools } from "../src/server";
import { memoryRedis } from "../src/memory-redis";
import { redisKv } from "../src/redis-kv";

const ORIGIN = "https://mcp.roamify.io";
const GOOD_TOKEN = "rmf_live_good_token_123";
const DOCS = [
  "# Roamify - full documentation",
  "---",
  "<!-- source: https://docs.getroamify.com/guides/troubleshooting -->",
  "",
  "# Troubleshooting",
  "",
  "## eSIM not connecting",
  "Turn on data roaming for the eSIM line and check that the APN is set. Restart the phone after installing.",
  "---",
  "<!-- source: https://docs.getroamify.com/errors -->",
  "",
  "# API errors",
  "",
  "## 409 Conflict",
  "A 409 means the referenceId is already used. Look the order up before you retry.",
].join("\n");

let env: { OAUTH_KV: KVNamespace; DEFAULT_ENVIRONMENT: string };
let upstream: Request[] = [];
const LISTED_TOKEN = "roamify_works_from_listed_addresses_only";
const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext;

beforeEach(() => {
  env = { OAUTH_KV: redisKv(memoryRedis()), DEFAULT_ENVIRONMENT: "production" };
  upstream = [];
  vi.stubGlobal("fetch", async (input: Request) => {
    const url = new URL(input.url);
    if (url.host === "docs.getroamify.com") return new Response(DOCS);
    upstream.push(input);
    const auth = input.headers.get("authorization");
    if (auth === `Bearer ${LISTED_TOKEN}`) {
      return Response.json({ message: "API key access not allowed from this IP address", status: "failed" }, { status: 403 });
    }
    if (auth !== `Bearer ${GOOD_TOKEN}`) return Response.json({ error: "Not found" }, { status: 404 });
    if (url.pathname === "/api/balance") {
      return Response.json({ status: "success", data: { balance: 3, currency: "USD" } });
    }
    if (url.pathname === "/api/compatible-devices") {
      return Response.json({
        status: "success",
        data: [
          { model: "iPhone 13 / iPhone 13 mini / iPhone 13 Pro", name: "iPhone 13 series", brand: "Apple", os: "ios", deviceType: "smartphone" },
          { model: "Samsung Galaxy S21 / S21+ / S21 Ultra", name: "Samsung Galaxy S21 series", brand: "Samsung", os: "android", deviceType: "smartphone" },
        ],
      });
    }
    if (url.pathname === "/api/esim/usage") {
      return Response.json({
        status: "success",
        data: { iccid: url.searchParams.get("iccid"), status: "ACTIVE", allowedData: 1024, remainingData: 100, expiredAt: 0 },
      });
    }
    if (url.pathname === "/api/esim/topup/packages") {
      const all = [
        { packageId: "tu-7d-1gb", package: "1 GB - 7 Days", day: 7, price: 5, data: { isUnlimited: false, dataAmount: 1024, dataUnit: "MB" } },
        { packageId: "tu-30d-5gb", package: "5 GB - 30 Days", day: 30, price: 12, data: { isUnlimited: false, dataAmount: 5120, dataUnit: "MB" } },
        { packageId: "tu-15d-3gb", package: "3 GB - 15 Days", day: 15, price: 9, data: { isUnlimited: false, dataAmount: 3072, dataUnit: "MB" } },
      ];
      const id = url.searchParams.get("packageId");
      return Response.json({ status: "success", data: id ? all.filter((t) => t.packageId === id) : all });
    }
    if (url.pathname === "/api/esim/packages") {
      return Response.json({
        status: "success",
        data: {
          packages: [
            {
              countryName: "Japan",
              countryCode: "JP",
              geography: "local",
              image: "https://example.com/jp.png",
              minPrice: 4,
              maxPrice: 4,
              signals: [{ code: "JP", name: "Japan", networks: ["5G"], carriers: ["SoftBank"] }],
              packages: [
                {
                  packageId: "jp-7d-3gb",
                  package: "3 GB - 7 Days",
                  day: 7,
                  price: 4,
                  dataAmount: 3072,
                  dataUnit: "MB",
                  callAmount: -1,
                  withHotspot: true,
                  withCall: false,
                  requirements: { travelDate: false },
                  notes: [],
                },
              ],
            },
          ],
        },
        pagination: { page: 1, pageSize: 10, hasNextPage: true },
      });
    }
    if (url.pathname === "/api/esim") {
      return Response.json({ status: "success", data: { esimId: "e1", iccid: "8988000000000000001", status: "ACTIVE" } });
    }
    return Response.json({ status: "success", data: { path: url.pathname, query: url.search } });
  });
});
afterEach(() => vi.unstubAllGlobals());

const call = (request: Request) => worker.fetch(request, env as never, ctx);

let id = 0;
async function rpc(
  method: string,
  params: unknown,
  opts: { path?: string; headers?: Record<string, string>; token?: string | null } = {},
) {
  const token = opts.token === undefined ? GOOD_TOKEN : opts.token;
  const res = await call(
    new Request(`${ORIGIN}${opts.path ?? "/mcp"}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...opts.headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    }),
  );
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: (text ? JSON.parse(text) : null) as any };
}

const toolText = (body: any) => body.result.content[0].text as string;

describe("with a Roamify API token in the header", () => {
  it("answers initialize with server info and the environment", async () => {
    const { status, body, headers } = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(status).toBe(200);
    expect(body.result.serverInfo.name).toBe("roamify");
    expect(body.result.instructions).toContain("production environment (https://api.getroamify.com)");
    expect(headers.get("access-control-allow-origin")).toBe("*");
  });

  it("lists every tool", async () => {
    const { body } = await rpc("tools/list", {});
    expect(body.result.tools.length).toBe(allTools.length);
    const order = body.result.tools.find((t: any) => t.name === "create_esim_order");
    expect(order.inputSchema.properties.confirm.type).toBe("boolean");
    expect(order.inputSchema.required).toContain("referenceId");
  });

  it("labels every tool as read-only or not, and destructive or not", async () => {
    const { body } = await rpc("tools/list", {});
    expect(body.result.tools.length).toBeGreaterThan(40);
    for (const { annotations } of body.result.tools) {
      for (const hint of ["readOnlyHint", "destructiveHint", "openWorldHint"]) expect(typeof annotations[hint]).toBe("boolean");
      if (annotations.readOnlyHint) expect(annotations.destructiveHint).toBe(false);
    }
  });

  it("calls production by default and sends the caller's token", async () => {
    const { body } = await rpc("tools/call", { name: "get_esim_packages", arguments: { countryCode: "JP" } });
    expect(body.result.isError).toBeUndefined();
    expect(upstream[0].url).toBe("https://api.getroamify.com/api/esim/packages?pageSize=10&countryCode=JP");
    expect(upstream[0].headers.get("authorization")).toBe(`Bearer ${GOOD_TOKEN}`);
  });

  it("uses Development for /mcp/dev, ?environment= and the header", async () => {
    const params = { name: "get_balance", arguments: {} };
    await rpc("tools/call", params, { path: "/mcp/dev" });
    await rpc("tools/call", params, { path: "/mcp?environment=development" });
    await rpc("tools/call", params, { headers: { "x-roamify-environment": "dev" } });
    expect(upstream.map((r) => new URL(r.url).host)).toEqual(Array(3).fill("api-dev.getroamify.com"));
  });

  it("rejects an unknown environment", async () => {
    const { status } = await rpc("tools/list", {}, { headers: { "x-roamify-environment": "staging" } });
    expect(status).toBe(400);
  });

  it("asks for confirmation before ordering, then orders", async () => {
    const args = { items: [{ packageId: "jp-7d-3gb", quantity: 1 }], referenceId: "r-1" };
    const first = await rpc("tools/call", { name: "create_esim_order", arguments: args });
    expect(toolText(first.body)).toContain("Not done yet");
    expect(toolText(first.body)).toContain("charges the partner's Roamify balance");
    // The preview reads the balance and the price, and changes nothing.
    expect(toolText(first.body)).toContain("Current balance: 3 USD. Estimated total: 4 USD");
    expect(toolText(first.body)).toContain("1 USD short");
    expect(upstream.every((r) => r.method === "GET")).toBe(true);
    upstream = [];

    const second = await rpc("tools/call", { name: "create_esim_order", arguments: { ...args, confirm: true } });
    expect(second.body.result.isError).toBeUndefined();
    expect(upstream).toHaveLength(1);
    expect(upstream[0].method).toBe("POST");
    expect(await upstream[0].json()).toEqual(args);
  });

  it("narrows tools with X-Roamify-Scopes", async () => {
    const headers = { "x-roamify-scopes": "roamify:read" };
    const { body } = await rpc("tools/list", {}, { headers });
    const names = body.result.tools.map((t: any) => t.name);
    expect(names).toContain("get_balance");
    expect(names).not.toContain("create_esim_order");
    const denied = await rpc("tools/call", { name: "create_esim_order", arguments: {} }, { headers });
    expect(denied.body.result.isError).toBe(true);
    expect(toolText(denied.body)).toContain("roamify:order");
  });

  it("passes API errors back as tool errors", async () => {
    const { body } = await rpc("tools/call", { name: "get_balance", arguments: {} }, { token: "wrong_token_abc" });
    expect(body.result.isError).toBe(true);
    expect(toolText(body)).toContain("HTTP 404");
  });

  it("accepts clients that only ask for JSON", async () => {
    const { status, body } = await rpc("tools/list", {}, { headers: { accept: "application/json" } });
    expect(status).toBe(200);
    expect(body.result.tools.length).toBe(allTools.length);
  });
});

describe("get_esim_packages", () => {
  it("returns a compact view with a smaller default page", async () => {
    const { body } = await rpc("tools/call", { name: "get_esim_packages", arguments: { country: "Japan" } });
    const result = JSON.parse(toolText(body));
    expect(result.destinations[0]).toMatchObject({ destination: "Japan", networks: { carriers: ["SoftBank"] } });
    expect(result.destinations[0].packages[0]).toEqual({
      packageId: "jp-7d-3gb",
      name: "3 GB - 7 Days",
      days: 7,
      priceUsd: 4,
      data: "3 GB",
      includes: ["hotspot"],
    });
    expect(result.next).toContain("page: 2");
    const sent = new URL(upstream[0].url).searchParams;
    expect(sent.get("pageSize")).toBe("10");
    expect(sent.has("view")).toBe(false);
  });

  it("uses a bigger page when package filters are set", async () => {
    await rpc("tools/call", { name: "get_esim_packages", arguments: { days: 7 } });
    expect(new URL(upstream[0].url).searchParams.get("pageSize")).toBe("50");
  });

  it("advertises its own pageSize default, and leaves the API default alone for view: full", async () => {
    const list = await rpc("tools/list", {});
    const tool = list.body.result.tools.find((t: any) => t.name === "get_esim_packages");
    expect(tool.inputSchema.properties.pageSize.default).toBe("10");
    await rpc("tools/call", { name: "get_esim_packages", arguments: { view: "full" } });
    expect(new URL(upstream[0].url).searchParams.has("pageSize")).toBe(false);
  });

  it("returns the API response unchanged with view: full", async () => {
    const { body } = await rpc("tools/call", {
      name: "get_esim_packages",
      arguments: { country: "Japan", pageSize: 5, view: "full" },
    });
    const result = JSON.parse(toolText(body));
    expect(result.data.packages[0].image).toBe("https://example.com/jp.png");
    expect(new URL(upstream[0].url).searchParams.get("pageSize")).toBe("5");
  });
});

describe("combined tools", () => {
  it("check_usage checks several eSIMs at once", async () => {
    const { body } = await rpc("tools/call", { name: "check_usage", arguments: { iccids: ["111", "222", "111"] } });
    const result = JSON.parse(toolText(body));
    expect(result.map((r: any) => r.iccid)).toEqual(["111", "222"]);
    expect(upstream.map((r) => new URL(r.url).search)).toEqual(["?iccid=111", "?iccid=222"]);
  });

  it("check_usage refuses more than 10", async () => {
    const iccids = Array.from({ length: 11 }, (_, i) => String(i));
    const { body } = await rpc("tools/call", { name: "check_usage", arguments: { iccids } });
    expect(body.result.isError).toBe(true);
  });

  it("diagnose_esim gathers details, events, usage and history", async () => {
    const { body } = await rpc("tools/call", { name: "diagnose_esim", arguments: { esimId: "e1" } });
    const result = JSON.parse(toolText(body));
    expect(result.esim.ok).toBe(true);
    expect(upstream.map((r) => new URL(r.url).pathname).sort()).toEqual(
      ["/api/esim", "/api/esim/events", "/api/esim/history", "/api/esim/usage"].sort(),
    );
    const usage = upstream.find((r) => new URL(r.url).pathname === "/api/esim/usage")!;
    expect(new URL(usage.url).searchParams.get("iccid")).toBe("8988000000000000001");
  });

  it("top-up preview prices the top-up for that eSIM", async () => {
    const { body } = await rpc("tools/call", {
      name: "create_top_up_order",
      arguments: { iccid: "8988", packageId: "tu-7d-1gb", referenceId: "t-1" },
    });
    expect(toolText(body)).toContain("Estimated total: 5 USD");
    expect(toolText(body)).toContain("2 USD short");
  });

  it("order preview flags a bad quantity", async () => {
    const { body } = await rpc("tools/call", {
      name: "create_esim_order",
      arguments: { items: [{ packageId: "jp-7d-3gb", quantity: 0 }], referenceId: "r-2" },
    });
    expect(toolText(body)).toContain("not a whole number of 1 or more");
    expect(toolText(body)).not.toContain("Estimated total");
  });

  it("find_top_ups still lists top-ups when usage has no data", async () => {
    vi.stubGlobal("fetch", async (input: Request) => {
      const url = new URL(input.url);
      upstream.push(input);
      if (url.pathname === "/api/esim/usage") return Response.json({ status: "success", data: null });
      return Response.json({ status: "success", data: [{ packageId: "tu-1", day: 7, price: 5, data: { dataAmount: 1024, dataUnit: "MB" } }] });
    });
    const { body } = await rpc("tools/call", { name: "find_top_ups", arguments: { iccid: "8988" } });
    const result = JSON.parse(toolText(body));
    expect(result.usage.unavailable).toBeDefined();
    expect(result.topUps[0].packageId).toBe("tu-1");
  });

  it("find_top_ups treats the unlimited sentinel as unlimited even without the flag", async () => {
    vi.stubGlobal("fetch", async (input: Request) => {
      const url = new URL(input.url);
      upstream.push(input);
      if (url.pathname === "/api/esim/usage") return Response.json({ status: "success", data: null });
      return Response.json({
        status: "success",
        data: [
          { packageId: "tu-unl", day: 7, price: 8, data: { dataAmount: 9007199254740991, dataUnit: "MB" } },
          { packageId: "tu-1gb", day: 7, price: 5, data: { dataAmount: 1024, dataUnit: "MB" } },
        ],
      });
    });
    const { body } = await rpc("tools/call", { name: "find_top_ups", arguments: { iccid: "8988", dataGb: 3 } });
    const result = JSON.parse(toolText(body));
    expect(result.topUps.map((t: any) => t.packageId)).toEqual(["tu-unl"]);
    expect(result.topUps[0].data).toBe("Unlimited");
  });

  it("check_device matches loosely written names", async () => {
    const hit = JSON.parse(toolText((await rpc("tools/call", { name: "check_device", arguments: { device: "galaxy s21+" } })).body));
    expect(hit.listed).toBe(true);
    expect(hit.matches[0].name).toBe("Samsung Galaxy S21 series");
    const miss = JSON.parse(toolText((await rpc("tools/call", { name: "check_device", arguments: { device: "iPhone 12" } })).body));
    expect(miss.listed).toBe(false);
    expect(miss.matches).toEqual([]);
  });

  it("find_top_ups shows usage and fitting top-ups, cheapest first", async () => {
    const { body } = await rpc("tools/call", { name: "find_top_ups", arguments: { iccid: "8988", days: 10 } });
    const result = JSON.parse(toolText(body));
    expect(result.usage).toMatchObject({ status: "ACTIVE", dataUsedPercent: 90 });
    expect(result.topUps.map((t: any) => t.packageId)).toEqual(["tu-15d-3gb", "tu-30d-5gb"]);
    expect(result.topUps[0]).toMatchObject({ data: "3 GB", partnerPriceUsd: 9, pricePerGbUsd: 3 });
  });

  it("search_docs finds matching sections with links", async () => {
    const { body } = await rpc("tools/call", { name: "search_docs", arguments: { query: "esim not connecting roaming" } });
    const hits = JSON.parse(toolText(body));
    expect(hits[0].url).toBe("https://docs.getroamify.com/guides/troubleshooting#esim-not-connecting");
    expect(hits[0].text).toContain("data roaming");
  });
});

describe("OAuth", () => {
  async function pkce() {
    const verifier = "v".repeat(20) + crypto.randomUUID() + crypto.randomUUID();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    return { verifier, challenge };
  }

  async function register() {
    const res = await call(
      new Request(`${ORIGIN}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Test Client",
          redirect_uris: ["https://client.example/callback"],
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
        }),
      }),
    );
    expect(res.status).toBe(201);
    return ((await res.json()) as { client_id: string }).client_id;
  }

  async function openConsent(clientId: string, challenge: string, resource = `${ORIGIN}/mcp`) {
    const url = new URL(`${ORIGIN}/authorize`);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: "https://client.example/callback",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "xyz",
      resource,
      scope: "roamify:read",
    }).toString();
    const res = await call(new Request(url));
    const html = await res.text();
    const handle = html.match(/name="handle" value="([^"]+)"/)?.[1];
    const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    return { res, html, handle: handle!, cookie };
  }

  async function submit(handle: string, cookie: string, fields: Record<string, string | string[]>) {
    const form = new URLSearchParams({ handle, decision: "approve" });
    for (const [k, v] of Object.entries(fields)) for (const x of [v].flat()) form.append(k, x);
    return call(
      new Request(`${ORIGIN}/authorize`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", cookie, origin: ORIGIN },
        body: form,
      }),
    );
  }

  it("advertises the sign-in addresses that the partner plugin package names", async () => {
    const mcp = JSON.parse(readFileSync(new URL("../marketplace/openai-partner/mcp.json", import.meta.url), "utf8"));
    const { url, extensions } = mcp.mcpServers["roamify-partner"];
    const { auth } = extensions["com.openai"];
    const read = async (path: string) => (await (await call(new Request(new URL(path, url)))).json()) as any;
    expect((await read("/.well-known/oauth-protected-resource/mcp")).resource).toBe(url);
    const as = await read("/.well-known/oauth-authorization-server");
    expect(as.authorization_endpoint).toBe(auth.authorizationUrl);
    expect(as.token_endpoint).toBe(auth.tokenUrl);
    expect(as.registration_endpoint).toBe(auth.registrationUrl);
  });

  it("publishes discovery metadata and challenges a request without a token", async () => {
    const res = await call(new Request(`${ORIGIN}/mcp`, { method: "POST", body: "{}" }));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("resource_metadata=");

    const pr = (await (await call(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`))).json()) as any;
    expect(pr.resource).toBe(`${ORIGIN}/mcp`);
    expect(pr.authorization_servers).toEqual([ORIGIN]);

    const as = (await (await call(new Request(`${ORIGIN}/.well-known/oauth-authorization-server`))).json()) as any;
    expect(as.registration_endpoint).toBe(`${ORIGIN}/oauth/register`);
    expect(as.scopes_supported).toEqual(expect.arrayContaining(["roamify:read", "roamify:order"]));
  });

  it("signs in with an API token, then calls the API with it", async () => {
    const clientId = await register();
    const { verifier, challenge } = await pkce();
    const { res, html, handle, cookie } = await openConsent(clientId, challenge);
    expect(res.status).toBe(200);
    expect(html).toContain("Test Client");
    expect(html).toContain("client.example");

    const approved = await submit(handle, cookie, {
      token: GOOD_TOKEN,
      environment: "development",
      scope: ["roamify:read"],
    });
    expect(approved.status).toBe(302);
    // The token was checked against the Development API before the grant.
    expect(upstream[0].url).toBe("https://api-dev.getroamify.com/api/balance");
    const location = new URL(approved.headers.get("location")!);
    expect(location.origin + location.pathname).toBe("https://client.example/callback");
    expect(location.searchParams.get("state")).toBe("xyz");

    const tokenRes = await call(
      new Request(`${ORIGIN}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: location.searchParams.get("code")!,
          redirect_uri: "https://client.example/callback",
          client_id: clientId,
          code_verifier: verifier,
          resource: `${ORIGIN}/mcp`,
        }),
      }),
    );
    expect(tokenRes.status).toBe(200);
    const { access_token } = (await tokenRes.json()) as any;
    expect(access_token).not.toContain(GOOD_TOKEN);

    upstream = [];
    const list = await rpc("tools/list", {}, { token: access_token });
    const names = list.body.result.tools.map((t: any) => t.name);
    expect(names).toContain("get_balance");
    expect(names).not.toContain("create_esim_order");

    const init = await rpc(
      "initialize",
      { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } },
      { token: access_token },
    );
    expect(init.body.result.instructions).toContain("development environment");

    const balance = await rpc("tools/call", { name: "get_balance", arguments: {} }, { token: access_token });
    expect(balance.body.result.isError).toBeUndefined();
    expect(upstream[0].url).toBe("https://api-dev.getroamify.com/api/balance");
    expect(upstream[0].headers.get("authorization")).toBe(`Bearer ${GOOD_TOKEN}`);
  });

  it("explains the shortened key that the Partner Portal shows, without asking the API", async () => {
    for (const token of ["roamify_...1a2b", "roamify_\u20261a2b"]) {
      const { challenge } = await pkce();
      const { handle, cookie } = await openConsent(await register(), challenge);
      upstream = [];
      const res = await submit(handle, cookie, { token, environment: "development" });
      expect(res.status).toBe(400);
      expect(await res.text()).toContain("shortened key");
      expect(upstream).toHaveLength(0);
    }
  });

  it("says when a key is refused for its IP allowlist, not for how it was copied", async () => {
    const { challenge } = await pkce();
    const { handle, cookie } = await openConsent(await register(), challenge);
    const res = await submit(handle, cookie, { token: LISTED_TOKEN, environment: "development" });
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(html).toContain("IP addresses on its allowlist");
    expect(html).not.toContain("copied the whole token");
    expect(html).not.toContain(LISTED_TOKEN);
  });

  it("shows an error and keeps the form when the token is wrong", async () => {
    const clientId = await register();
    const { challenge } = await pkce();
    const { handle, cookie } = await openConsent(clientId, challenge);
    const res = await submit(handle, cookie, { token: "not_the_right_token", environment: "production" });
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(html).toContain("accept that token for Production");
    expect(html).not.toContain("not_the_right_token");
    expect(html).toMatch(/name="handle" value="[^"]+"/);
  });

  it("lets the person pick the environment, Production by default", async () => {
    const clientId = await register();
    const { challenge } = await pkce();
    const { html } = await openConsent(clientId, challenge);
    expect(html).toMatch(/value="production" checked/);
    expect(html).toMatch(/value="development"/);
  });

  it("serves info, health and 404", async () => {
    const info = (await (await call(new Request(`${ORIGIN}/`))).json()) as any;
    expect(info.mcp.development).toBe(`${ORIGIN}/mcp/dev`);
    expect((await call(new Request(`${ORIGIN}/health`))).status).toBe(200);
    expect((await call(new Request(`${ORIGIN}/nope`))).status).toBe(404);
  });
});
