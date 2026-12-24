import { OAuthProvider, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { handleAuthorize } from "./authorize";
import { StoreNotConfiguredError } from "./redis-kv";
import { API_URLS, apiBaseUrl, EnvironmentError, resolveEnvironment, type Environment } from "./environments";
import { allTools, createServer } from "./server";
import { SPEC_VERSION } from "./generated/tools";
import { CHANNEL_PATHS, channelFor, TRAVEL_PATH, type Channel } from "./travel/channels";
import { createTravelServer } from "./travel/server";
import { SCOPES, type Env, type RoamifyProps, type Scope } from "./types";
import { VERSION } from "./version";

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers":
    "authorization, content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id, x-roamify-environment, x-roamify-scopes",
  "access-control-expose-headers": "mcp-session-id, mcp-protocol-version, www-authenticate",
  "access-control-max-age": "86400",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) if (!headers.has(k)) headers.set(k, v);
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

/** X-Roamify-Scopes narrows what a raw API token may do, e.g. "roamify:read". */
function headerScopes(request: Request): Scope[] {
  const raw = request.headers.get("x-roamify-scopes");
  if (!raw) return [...SCOPES];
  const asked = new Set(raw.split(/[\s,]+/).filter(Boolean));
  return SCOPES.filter((s) => asked.has(s));
}

interface McpContext {
  props: RoamifyProps;
  auth?: { scope?: string[] };
}

/**
 * Stateless: every POST is answered on its own, so there is no session to
 * stream to (GET) or to end (DELETE).
 */
async function answer(request: Request, createMcpServer: () => ReturnType<typeof createServer>): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { allow: "POST, OPTIONS" } });
  }
  const server = createMcpServer();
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

/** The traveller app for the app stores: public, read-only, no Roamify token. */
function handleTravel(request: Request, env: Env, channel: Channel): Promise<Response> {
  return answer(request, () =>
    createTravelServer(
      { channel, baseUrl: apiBaseUrl("production", env), userAgent: `roamify-travel/${VERSION}` },
      new URL(request.url).origin,
    ),
  );
}

/**
 * The Roamify Partner plugin's own hostname for ChatGPT. It is the same server: OpenAI checks one plugin per
 * hostname, and mcp.roamify.io holds the check for the Roamify plugin.
 */
export const PARTNER_PLUGIN_HOST = "partner-mcp.roamify.io";

/** From the OpenAI plugin portal, for the Roamify plugin. Not a secret: anyone can read it at the address below. */
const OPENAI_APPS_CHALLENGE = "FluVL1UkdDhi0l7kQyUIu2rHAAxq9mpjpK5L9J3i2c8";

/** The same for the Roamify Partner plugin, served on its own hostname only. */
const OPENAI_PARTNER_APPS_CHALLENGE = "IY-RAxOiTA4CStqa0-v9odXAn3Bz68WZnP7LcBf1Cgk";

/** From the Muse connector form, for this host. Not a secret: the address of the file holds it too. */
const MUSE_CHALLENGE = "1f9d2114f582cb325b2059a3ffaef463f2da4ce8c83faa0af726730cbf0be222";

/** The files OpenAI, Google and Muse read to check that Roamify owns this domain. The tokens come from their consoles. */
function domainVerification({ hostname, pathname }: URL, env: Env): Response | undefined {
  if (pathname === "/.well-known/openai-apps-challenge") {
    const token =
      hostname === PARTNER_PLUGIN_HOST
        ? env.OPENAI_PARTNER_APPS_CHALLENGE?.trim() || OPENAI_PARTNER_APPS_CHALLENGE
        : env.OPENAI_APPS_CHALLENGE?.trim() || OPENAI_APPS_CHALLENGE;
    return new Response(token, { headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  if (pathname === `/.well-known/muse-challenge/${MUSE_CHALLENGE}`) {
    return new Response(`muse-challenge=${MUSE_CHALLENGE}`, { headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  if (pathname === "/.well-known/google-connected-apps" && env.GOOGLE_CONNECTED_APPS_TOKENS) {
    return json({ verification_tokens: env.GOOGLE_CONNECTED_APPS_TOKENS.split(",").map((t) => t.trim()).filter(Boolean) });
  }
  return undefined;
}

async function handleMcp(request: Request, env: Env, ctx: McpContext): Promise<Response> {
  const props = ctx.props;
  let environment: Environment = props.environment;
  let scopes: Scope[] = props.scopes;
  if (props.via === "oauth" && ctx.auth?.scope) {
    // A refreshed token can carry fewer scopes than the grant; use the narrower set.
    const tokenScopes = new Set(ctx.auth.scope);
    scopes = scopes.filter((s) => tokenScopes.has(s));
  }
  if (props.via === "api-token") {
    try {
      environment = resolveEnvironment(request, env);
    } catch (error) {
      if (error instanceof EnvironmentError) return jsonRpcError(400, error.message);
      throw error;
    }
  }

  return answer(request, () =>
    createServer({
      environment,
      scopes,
      ctx: {
        baseUrl: apiBaseUrl(environment, env),
        authorization: `Bearer ${props.roamifyToken}`,
        userAgent: `roamify-mcp/${VERSION}`,
      },
    }),
  );
}

const apiHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    // The provider sets ctx.props (from the grant or resolveExternalToken) and ctx.auth.
    return withCors(await handleMcp(request, env, ctx as unknown as McpContext));
  },
};

const defaultHandler = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/authorize") {
      // The provider adds its helpers to env before calling this handler.
      return handleAuthorize(request, env as Env & { OAUTH_PROVIDER: OAuthHelpers });
    }
    if (url.pathname === "/health") return withCors(json({ status: "ok", version: VERSION }));
    if (url.pathname === "/" && request.method === "GET") {
      return withCors(
        json({
          name: "Roamify MCP server",
          version: VERSION,
          apiSpecVersion: SPEC_VERSION,
          mcp: { production: `${url.origin}/mcp`, development: `${url.origin}/mcp/dev` },
          apis: API_URLS,
          auth:
            "OAuth: add the URL to your MCP client and sign in with your Roamify API token. " +
            "Or send the token yourself as `Authorization: Bearer <token>`.",
          scopes: SCOPES,
          tools: allTools.map((t) => ({ name: t.name, scope: t.scope })),
          travellerApp: {
            about: "Public, read-only tools for travellers. No sign-in.",
            mcp: Object.fromEntries(Object.entries(CHANNEL_PATHS).map(([id, path]) => [id, `${url.origin}${path}`])),
          },
          docs: "https://docs.getroamify.com",
          source: "https://github.com/RoamifyHQ/roamify-mcp",
        }),
      );
    }
    return withCors(json({ error: "Not found" }, 404));
  },
};

// The provider is bound to the origin it serves (mcp.roamify.io, a vercel.app
// preview or localhost), so tokens issued on one origin are never accepted on another.
const providers = new Map<string, OAuthProvider<Env>>();

function providerFor(origin: string): OAuthProvider<Env> {
  let provider = providers.get(origin);
  if (provider) return provider;
  const resource = `${origin}/mcp`;
  provider = new OAuthProvider<Env>({
    apiRoute: "/mcp",
    apiHandler,
    defaultHandler,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    // CIMD fetches client metadata from any URL; the provider only does that safely
    // inside Cloudflare Workers, so clients register through DCR instead.
    clientIdMetadataDocumentEnabled: false,
    scopesSupported: [...SCOPES, "offline_access"],
    resourceMetadata: {
      resource,
      authorization_servers: [origin],
      resource_name: "Roamify Partner",
      resource_documentation: "https://github.com/RoamifyHQ/roamify-mcp#readme",
    } as { resource: string; authorization_servers: string[] },
    // Compatibility for clients that send a Roamify API token themselves
    // (Claude Code, Cursor, scripts). The token goes only to the Roamify API.
    resolveExternalToken: async ({ token, request }) => {
      if (!/^[\x21-\x7e]{8,4096}$/.test(token)) return null;
      const props: RoamifyProps = {
        roamifyToken: token,
        environment: "production", // replaced per request by resolveEnvironment()
        scopes: headerScopes(request),
        via: "api-token",
      };
      return { props, audience: resource };
    },
  });
  providers.set(origin, provider);
  return provider;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
    const url = new URL(request.url);
    // The server is only ever public over HTTPS. Treat every non-loopback host as
    // https so OAuth URLs stay valid; plain http stays only for localhost testing.
    if (url.protocol === "http:" && !isLoopback(url.hostname)) {
      url.protocol = "https:";
      request = new Request(url, request);
    }
    const verification = domainVerification(url, env);
    if (verification) return verification;
    if (url.pathname === TRAVEL_PATH || url.pathname.startsWith(`${TRAVEL_PATH}/`)) {
      const channel = channelFor(url.pathname);
      return withCors(channel ? await handleTravel(request, env, channel) : json({ error: "Not found" }, 404));
    }
    let response: Response;
    try {
      // The provider keeps its helpers on env and reuses any it finds there. A copy per request stops one
      // hostname's helpers from being used for another, which would tie the sign-in to the wrong address.
      response = await providerFor(url.origin).fetch(request, { ...env }, ctx);
    } catch (error) {
      if (!(error instanceof StoreNotConfiguredError)) throw error;
      response = json({ error: "temporarily_unavailable", error_description: error.message }, 503);
    }
    return url.pathname.startsWith("/mcp") || url.pathname.startsWith("/.well-known") ? withCors(response) : response;
  },
} satisfies ExportedHandler<Env>;

function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "localhost" || host === "[::1]" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}
