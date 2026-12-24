/**
 * Vercel entry point. Vercel's Node.js runtime calls this with Node's request
 * and response objects; it turns them into a web Request, runs the same
 * handler the tests use, and writes the Response back.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { Redis } from "@upstash/redis";
import worker from "./index";
import { memoryRedis } from "./memory-redis";
import { redisKv, type RedisLike } from "./redis-kv";
import type { Env } from "./types";

/** Redis from the Vercel Marketplace (Upstash). Either pair of variable names works. */
function redisFromEnv(vars: NodeJS.ProcessEnv): RedisLike | undefined {
  const url = vars.KV_REST_API_URL ?? vars.UPSTASH_REDIS_REST_URL;
  const token = vars.KV_REST_API_TOKEN ?? vars.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return vars.MEMORY_STORE === "1" ? memoryRedis() : undefined;
  return new Redis({ url, token, automaticDeserialization: false }) as unknown as RedisLike;
}

let env: Env | undefined;
function getEnv(): Env {
  env ??= {
    OAUTH_KV: redisKv(redisFromEnv(process.env), process.env.REDIS_KEY_PREFIX ?? "roamify-mcp:"),
    DEFAULT_ENVIRONMENT: process.env.DEFAULT_ENVIRONMENT,
    PRODUCTION_API_URL: process.env.PRODUCTION_API_URL,
    DEVELOPMENT_API_URL: process.env.DEVELOPMENT_API_URL,
    OPENAI_APPS_CHALLENGE: process.env.OPENAI_APPS_CHALLENGE,
    OPENAI_PARTNER_APPS_CHALLENGE: process.env.OPENAI_PARTNER_APPS_CHALLENGE,
    GOOGLE_CONNECTED_APPS_TOKENS: process.env.GOOGLE_CONNECTED_APPS_TOKENS,
  };
  return env;
}

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.split(",")[0]?.trim();

/** Rebuild the public URL the caller used. */
export function publicUrl(req: IncomingMessage): URL {
  const host = first(req.headers["x-forwarded-host"]) ?? first(req.headers.host) ?? "localhost";
  const proto = first(req.headers["x-forwarded-proto"]) ?? "http";
  const url = new URL(req.url ?? "/", `${proto}://${host}`);
  // vercel.json routes every path to this one function and passes the path it was
  // called on as __path, in case the platform hands us the rewritten URL.
  const original = url.searchParams.get("__path");
  if (original !== null) {
    url.searchParams.delete("__path");
    url.pathname = original.startsWith("/") ? original : `/${original}`;
  }
  return url;
}

export async function toRequest(req: IncomingMessage): Promise<Request> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) headers.append(name, v);
  }
  const method = req.method ?? "GET";
  let body: Uint8Array | undefined;
  if (method !== "GET" && method !== "HEAD") {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > 4 * 1024 * 1024) throw new Error("Request body too large");
      chunks.push(chunk as Buffer);
    }
    body = new Uint8Array(Buffer.concat(chunks));
  }
  return new Request(publicUrl(req), { method, headers, body });
}

export async function writeResponse(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status;
  const cookies = response.headers.getSetCookie();
  response.headers.forEach((value, name) => {
    if (name !== "set-cookie") res.setHeader(name, value);
  });
  if (cookies.length) res.setHeader("set-cookie", cookies);
  if (!response.body) return void res.end();
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    res.write(value);
  }
  res.end();
}

const pending = new Set<Promise<unknown>>();
const ctx = {
  waitUntil(promise: Promise<unknown>) {
    const p = promise.catch(() => undefined).finally(() => pending.delete(p));
    pending.add(p);
  },
  passThroughOnException() {},
  props: {},
} as unknown as ExecutionContext;

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const response = await worker.fetch(await toRequest(req), getEnv(), ctx);
    await writeResponse(res, response);
  } catch (error) {
    console.error(error);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
    }
    res.end(JSON.stringify({ error: "server_error" }));
  } finally {
    // Let background work (none today) finish before Vercel freezes the function.
    if (pending.size) await Promise.allSettled([...pending]);
  }
}
