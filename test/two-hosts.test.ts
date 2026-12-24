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
