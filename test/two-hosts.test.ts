import { beforeEach, expect, it, vi } from "vitest";
import worker from "../src/index";
import { memoryRedis } from "../src/memory-redis";
import { redisKv } from "../src/redis-kv";
import type { Env } from "../src/types";

const KEY = "roamify_good_key_for_tests";
const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext;
let env: Env;

beforeEach(() => {
  env = { OAUTH_KV: redisKv(memoryRedis()), DEFAULT_ENVIRONMENT: "production" };
  vi.stubGlobal("fetch", async () => Response.json({ status: "success", data: { balance: 3, currency: "USD" } }));
});

const call = (request: Request) => worker.fetch(request, env, ctx);

/** The whole sign-in as ChatGPT does it: its link has no `resource` and no `scope`. */
async function signIn(origin: string) {
  const redirect = "https://chatgpt.com/connector/oauth/test";
  const reg = (await (
    await call(
      new Request(`${origin}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_name: "ChatGPT", redirect_uris: [redirect], token_endpoint_auth_method: "none" }),
      }),
    )
  ).json()) as { client_id: string };
  const verifier = "v".repeat(50);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const challenge = btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: reg.client_id,
    redirect_uri: redirect,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "s",
  });
  const open = await call(new Request(`${origin}/authorize?${query}`));
  const handle = (await open.text()).match(/name="handle" value="([^"]+)"/)![1];
  const cookie = open.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const approved = await call(
    new Request(`${origin}/authorize`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie, origin },
      body: new URLSearchParams({ handle, decision: "approve", token: KEY, environment: "development", scope: "roamify:read" }),
    }),
  );
  expect(approved.status).toBe(302);
  const code = new URL(approved.headers.get("location")!).searchParams.get("code")!;
  const token = await call(
    new Request(`${origin}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirect,
        client_id: reg.client_id,
        code_verifier: verifier,
      }),
    }),
  );
  return { status: token.status, body: (await token.json()) as Record<string, unknown> };
}

it("signs in on both hostnames from one process, whichever is visited first", async () => {
  for (const order of [
    ["https://mcp.roamify.io", "https://partner-mcp.roamify.io"],
    ["https://partner-mcp.roamify.io", "https://mcp.roamify.io"],
  ]) {
    env = { OAUTH_KV: redisKv(memoryRedis()), DEFAULT_ENVIRONMENT: "production" };
    for (const origin of order) expect(await signIn(origin)).toMatchObject({ status: 200 });
  }
});

/** Every tool, as a partner who sent their own key sees them. */
async function listTools(origin: string, path = "/mcp") {
  const rpc = async (method: string, params: object) =>
    (await (
      await call(
        new Request(`${origin}${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${KEY}`,
            "x-roamify-scopes": "roamify:read roamify:order roamify:manage roamify:destructive",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        }),
      )
    ).json()) as { result: any };
  return { rpc, tools: (await rpc("tools/list", {})).result.tools as { name: string }[] };
}

it("asks for no ID or passport number on the ChatGPT hostname, and keeps every tool on the other", async () => {
  const insuranceWrites = ["create_insurance_order", "apply_insurance"];
  const main = await listTools("https://mcp.roamify.io");
  for (const path of ["/mcp", "/mcp/dev"]) {
    const plugin = await listTools("https://partner-mcp.roamify.io", path);
    expect(main.tools.map((t) => t.name).filter((n) => !plugin.tools.some((t) => t.name === n)).sort()).toEqual([...insuranceWrites].sort());
    expect(JSON.stringify(plugin.tools)).not.toMatch(/"(passportNumber|idNumber)"/);
    for (const name of insuranceWrites) {
      const { result } = await plugin.rpc("tools/call", { name, arguments: { confirm: true } });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("not available in this app");
    }
  }
  expect(main.tools.map((t) => t.name)).toEqual(expect.arrayContaining(insuranceWrites));
});

it("doesn't offer insurance orders on the ChatGPT hostname's sign-in page", async () => {
  const page = async (origin: string) => {
    const redirect = "https://chatgpt.com/connector/oauth/test";
    const reg = await call(
      new Request(`${origin}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_name: "ChatGPT", redirect_uris: [redirect], token_endpoint_auth_method: "none" }),
      }),
    );
    const { client_id } = (await reg.json()) as { client_id: string };
    const query = new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: redirect,
      code_challenge: "a".repeat(43),
      code_challenge_method: "S256",
      state: "s",
    });
    const res = await call(new Request(`${origin}/authorize?${query}`));
    expect(res.status).toBe(200);
    return res.text();
  };
  const plugin = await page("https://partner-mcp.roamify.io");
  expect(plugin).toContain("eSIM orders, top-ups and vouchers.");
  expect(plugin).not.toMatch(/insurance orders|apply insurance/);
  expect(await page("https://mcp.roamify.io")).toMatch(/insurance orders[^]*apply insurance/);
});
