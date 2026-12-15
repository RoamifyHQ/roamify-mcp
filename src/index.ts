import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { apiBaseUrl, EnvironmentError, resolveEnvironment, API_URLS } from "./environments";
import { createServer } from "./server";
import { tools, SPEC_VERSION } from "./generated/tools";
import type { Env } from "./types";
import { VERSION } from "./version";

const MCP_PATHS = new Set(["/mcp", "/mcp/", "/dev/mcp", "/dev/mcp/"]);

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers":
    "authorization, content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id, x-roamify-environment",
  "access-control-expose-headers": "mcp-session-id, mcp-protocol-version",
  "access-control-max-age": "86400",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function jsonRpcError(status: number, message: string): Response {
  return json({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }, status);
}

/**
 * The MCP transport refuses a POST unless Accept lists both JSON and SSE.
 * This server always answers with JSON, so accept clients that only ask for
 * JSON (or send no Accept header) too.
 */
function withMcpAccept(request: Request): Request {
  const accept = request.headers.get("accept") ?? "";
  if (accept.includes("application/json") && accept.includes("text/event-stream")) return request;
  const headers = new Headers(request.headers);
  headers.set("accept", "application/json, text/event-stream");
  return new Request(request, { headers });
}

async function handleMcp(request: Request, env: Env): Promise<Response> {
  // Stateless server: every POST is answered on its own, so there is no
  // session to stream to (GET) or to end (DELETE).
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { allow: "POST, OPTIONS" } });
  }

  let environment;
  try {
    environment = resolveEnvironment(request, env);
  } catch (error) {
    if (error instanceof EnvironmentError) return jsonRpcError(400, error.message);
    throw error;
  }

  const authorization = request.headers.get("authorization");
  if (authorization && !/^Bearer\s+\S+/i.test(authorization)) {
    return jsonRpcError(401, "The Authorization header must be `Bearer <your Roamify API token>`.");
  }

  const server = createServer({
    environment,
    ctx: {
      baseUrl: apiBaseUrl(environment, env),
      authorization,
      userAgent: `roamify-mcp/${VERSION}`,
    },
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(withMcpAccept(request));
  } finally {
    await server.close();
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });

    if (MCP_PATHS.has(url.pathname)) return withCors(await handleMcp(request, env));

    if (url.pathname === "/health") return withCors(json({ status: "ok", version: VERSION }));

    if (url.pathname === "/" && request.method === "GET") {
      return withCors(
        json({
          name: "Roamify MCP server",
          version: VERSION,
          apiSpecVersion: SPEC_VERSION,
          mcp: {
            production: `${url.origin}/mcp`,
            development: `${url.origin}/dev/mcp`,
          },
          apis: API_URLS,
          auth: "Send your Roamify API token as `Authorization: Bearer <token>`.",
          tools: tools.map((t) => t.name),
          docs: "https://docs.getroamify.com",
          source: "https://github.com/RoamifyHQ/roamify-mcp",
        }),
      );
    }

    return withCors(json({ error: "Not found" }, 404));
  },
} satisfies ExportedHandler<Env>;
