import type { ToolDefinition } from "./types";

export interface CallContext {
  baseUrl: string;
  /** The caller's own `Authorization` header value, passed through unchanged. */
  authorization: string | null;
  fetch?: typeof fetch;
  userAgent: string;
}

export interface ApiResult {
  ok: boolean;
  status: number;
  body: unknown;
}

export class ToolInputError extends Error {}

function asQueryValue(value: unknown): string[] {
  if (value === undefined || value === null || value === "") return [];
  if (Array.isArray(value)) return value.flatMap(asQueryValue);
  if (typeof value === "object") return [JSON.stringify(value)];
  return [String(value)];
}

/** Builds the upstream request for one tool call. Exported for tests. */
export function buildRequest(tool: ToolDefinition, args: Record<string, unknown>, ctx: CallContext): Request {
  const known = new Set([...tool.pathParams, ...tool.queryParams, ...tool.bodyParams]);
  const unknown = Object.keys(args).filter((k) => !known.has(k));
  if (unknown.length) throw new ToolInputError(`Unknown input: ${unknown.join(", ")}`);

  let path = tool.path;
  for (const name of tool.pathParams) {
    const value = args[name];
    if (value === undefined || value === null || value === "") {
      throw new ToolInputError(`Missing required input: ${name}`);
    }
    path = path.replace(`{${name}}`, encodeURIComponent(String(value)));
  }

  const url = new URL(ctx.baseUrl + path);
  // The base URL is fixed per environment; make sure a crafted path value
  // can never point the request at another host.
  if (url.origin !== new URL(ctx.baseUrl).origin) throw new ToolInputError("Invalid path input");
  for (const name of tool.queryParams) {
    for (const v of asQueryValue(args[name])) url.searchParams.append(name, v);
  }

  const headers = new Headers({ accept: "application/json", "user-agent": ctx.userAgent });
  if (ctx.authorization) headers.set("authorization", ctx.authorization);

  let body: string | undefined;
  if (tool.bodyMode === "flat") {
    const payload: Record<string, unknown> = {};
    for (const name of tool.bodyParams) if (args[name] !== undefined) payload[name] = args[name];
    body = JSON.stringify(payload);
  } else if (tool.bodyMode === "wrapped") {
    body = JSON.stringify(args.body ?? {});
  }
  if (body !== undefined) headers.set("content-type", "application/json");

  return new Request(url.toString(), { method: tool.method, headers, body, redirect: "manual" });
}

export async function callApi(tool: ToolDefinition, args: Record<string, unknown>, ctx: CallContext): Promise<ApiResult> {
  const request = buildRequest(tool, args, ctx);
  const response = await (ctx.fetch ?? fetch)(request);
  const text = await response.text();
  let body: unknown = text;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      // Not JSON; return the text as is.
    }
  }
  return { ok: response.ok, status: response.status, body };
}
