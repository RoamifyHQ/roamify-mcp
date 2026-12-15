import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { memoryRedis } from "../src/memory-redis";
import { redisKv, StoreNotConfiguredError } from "../src/redis-kv";
import handler from "../src/vercel";

describe("Redis-backed store", () => {
  it("stores values, JSON, metadata and expiry", async () => {
    const kv = redisKv(memoryRedis(), "t:");
    await kv.put("a", JSON.stringify({ x: 1 }), { metadata: { owner: "me" } });
    expect(await kv.get("a", { type: "json" })).toEqual({ x: 1 });
    expect(await kv.get("a")).toBe('{"x":1}');
    expect((await kv.getWithMetadata("a")).metadata).toEqual({ owner: "me" });
    await kv.put("short", "1", { expiration: Math.floor(Date.now() / 1000) - 1 });
    expect(await kv.get("short")).toBeNull();
    await kv.delete("a");
    expect(await kv.get("a")).toBeNull();
  });

  it("lists by prefix across pages with metadata", async () => {
    const kv = redisKv(memoryRedis(), "t:");
    for (let i = 0; i < 25; i++) await kv.put(`grant:u1:g${i}`, "{}", { metadata: { i } });
    await kv.put("grant:u2:x", "{}");
    await kv.put("client:c1", "{}");
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await kv.list({ prefix: "grant:u1:", limit: 10, cursor });
      expect(page.keys.length).toBeLessThanOrEqual(10);
      for (const k of page.keys) {
        seen.push(k.name);
        expect(k.metadata).toEqual({ i: Number(k.name.split(":g")[1]) });
      }
      cursor = page.list_complete ? undefined : (page as { cursor: string }).cursor;
    } while (cursor);
    expect(seen.sort()).toEqual(Array.from({ length: 25 }, (_, i) => `grant:u1:g${i}`).sort());
  });

  it("treats a missing store as empty and refuses writes", async () => {
    const kv = redisKv(undefined);
    expect(await kv.get("x")).toBeNull();
    expect((await kv.list({ prefix: "" })).keys).toEqual([]);
    await expect(kv.put("x", "1")).rejects.toBeInstanceOf(StoreNotConfiguredError);
  });
});

describe("Vercel function", () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    delete process.env.KV_REST_API_URL;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.MEMORY_STORE;
    server = createServer(handler);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("serves the info page on the public host and path", async () => {
    const res = await fetch(`${base}/index?__path=/`, {
      headers: { "x-forwarded-host": "mcp.roamify.io", "x-forwarded-proto": "https" },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.mcp.production).toBe("https://mcp.roamify.io/mcp");
  });

  it("answers MCP with a header token, keeping the query", async () => {
    const res = await fetch(`${base}/index?__path=/mcp&environment=development`, {
      method: "POST",
      headers: {
        "x-forwarded-host": "mcp.roamify.io",
        "x-forwarded-proto": "https",
        authorization: "Bearer test_token_12345",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } },
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.result.instructions).toContain("development environment");
  });

  it("challenges a request without a token", async () => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "x-forwarded-host": "mcp.roamify.io", "x-forwarded-proto": "https", "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(
      "https://mcp.roamify.io/.well-known/oauth-protected-resource/mcp",
    );
  });

  it("says sign-in isn't set up when Redis is missing", async () => {
    const res = await fetch(`${base}/oauth/register`, {
      method: "POST",
      headers: { "x-forwarded-host": "mcp.roamify.io", "x-forwarded-proto": "https", "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["https://client.example/cb"], token_endpoint_auth_method: "none" }),
    });
    expect(res.status).toBe(503);
    expect(((await res.json()) as any).error_description).toContain("Redis");
  });
});
