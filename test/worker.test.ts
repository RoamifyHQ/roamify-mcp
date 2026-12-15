import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";

const env = { DEFAULT_ENVIRONMENT: "production" };
let upstream: Request[] = [];

beforeEach(() => {
  upstream = [];
  vi.stubGlobal("fetch", async (input: Request) => {
    upstream.push(input);
    if (new URL(input.url).pathname === "/api/balance" && input.headers.get("authorization") === "Bearer bad") {
      return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
    }
    return new Response(JSON.stringify({ status: "success", data: { path: new URL(input.url).pathname } }), {
      headers: { "content-type": "application/json" },
    });
  });
});
afterEach(() => vi.unstubAllGlobals());

let id = 0;
async function rpc(method: string, params: unknown, opts: { path?: string; headers?: Record<string, string> } = {}) {
  const res = await worker.fetch(
    new Request(`https://mcp.roamify.io${opts.path ?? "/mcp"}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...opts.headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    }),
    env,
  );
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
}

describe("worker", () => {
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

  it("lists all tools without a token", async () => {
    const { body } = await rpc("tools/list", {});
    expect(body.result.tools.length).toBe(42);
  });

  it("calls production by default with the caller's token", async () => {
    const { body } = await rpc(
      "tools/call",
      { name: "get_esim_packages", arguments: { countryCode: "JP" } },
      { headers: { authorization: "Bearer tok" } },
    );
    expect(body.result.isError).toBeUndefined();
    expect(upstream[0].url).toBe("https://api.getroamify.com/api/esim/packages?countryCode=JP");
    expect(upstream[0].headers.get("authorization")).toBe("Bearer tok");
  });

  it("uses Development for /dev/mcp, ?environment= and the header", async () => {
    const call = { name: "get_balance", arguments: {} };
    const auth = { authorization: "Bearer tok" };
    await rpc("tools/call", call, { path: "/dev/mcp", headers: auth });
    await rpc("tools/call", call, { path: "/mcp?environment=development", headers: auth });
    await rpc("tools/call", call, { headers: { ...auth, "x-roamify-environment": "dev" } });
    expect(upstream.map((r) => new URL(r.url).host)).toEqual([
      "api-dev.getroamify.com",
      "api-dev.getroamify.com",
      "api-dev.getroamify.com",
    ]);
  });

  it("accepts clients that only ask for JSON", async () => {
    const { status, body } = await rpc("tools/list", {}, { headers: { accept: "application/json" } });
    expect(status).toBe(200);
    expect(body.result.tools.length).toBe(42);
  });

  it("rejects an unknown environment", async () => {
    const { status } = await rpc("tools/list", {}, { headers: { "x-roamify-environment": "staging" } });
    expect(status).toBe(400);
  });

  it("explains a missing token without calling the API", async () => {
    const { body } = await rpc("tools/call", { name: "get_balance", arguments: {} });
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toContain("Authorization: Bearer");
    expect(upstream).toHaveLength(0);
  });

  it("calls open endpoints without a token", async () => {
    const { body } = await rpc("tools/call", { name: "get_esim_countries", arguments: {} });
    expect(body.result.isError).toBeUndefined();
    expect(upstream[0].headers.has("authorization")).toBe(false);
  });

  it("passes API errors back as tool errors", async () => {
    const { body } = await rpc(
      "tools/call",
      { name: "get_balance", arguments: {} },
      { headers: { authorization: "Bearer bad" } },
    );
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toContain("HTTP 404");
  });

  it("rejects an Authorization header that is not a bearer token", async () => {
    const { status } = await rpc("tools/list", {}, { headers: { authorization: "Basic xyz" } });
    expect(status).toBe(401);
  });

  it("returns 405 for GET on the MCP endpoint and serves info and health", async () => {
    expect((await worker.fetch(new Request("https://mcp.roamify.io/mcp"), env)).status).toBe(405);
    const info = (await (await worker.fetch(new Request("https://mcp.roamify.io/"), env)).json()) as any;
    expect(info.mcp.development).toBe("https://mcp.roamify.io/dev/mcp");
    expect((await worker.fetch(new Request("https://mcp.roamify.io/health"), env)).status).toBe(200);
    expect((await worker.fetch(new Request("https://mcp.roamify.io/nope"), env)).status).toBe(404);
  });
});
