import {
  AuthorizationError,
  CimdFetchError,
  type AuthRequest,
  type ConsentDescription,
  type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";
import { apiBaseUrl, parseEnvironment, type Environment } from "./environments";
import { PARTNER_PLUGIN_HOST } from "./partner-plugin";
import { SCOPES, type Env, type RoamifyProps, type Scope } from "./types";
import { VERSION } from "./version";

const SCOPE_TEXT: Record<Scope, { label: string; detail: string }> = {
  "roamify:read": {
    label: "Read",
    detail: "Plans, prices, orders, eSIMs, usage, balance, vouchers, refunds, insurance and exchange rates.",
  },
  "roamify:order": {
    label: "Place orders",
    detail: "eSIM orders, top-ups, vouchers and insurance orders. These charge your balance.",
  },
  "roamify:manage": {
    label: "Manage eSIMs",
    detail: "Generate eSIM profiles and install links, send SMS, apply insurance, and request or cancel refunds.",
  },
  "roamify:destructive": {
    label: "Revoke vouchers",
    detail: "Revoke unused vouchers. This cannot be undone.",
  },
};

/** The same without the insurance tools that the ChatGPT plugin leaves out. */
const PLUGIN_SCOPE_DETAIL: Partial<Record<Scope, string>> = {
  "roamify:order": "eSIM orders, top-ups and vouchers. These charge your balance.",
  "roamify:manage": "Generate eSIM profiles and install links, send SMS, and request or cancel refunds.",
};

function isPluginRequest(authRequest: AuthRequest): boolean {
  return [authRequest.resource].flat().some((r) => r !== undefined && new URL(r).hostname === PARTNER_PLUGIN_HOST);
}

/** Ticked by default when the client asks for no particular scopes. */
const DEFAULT_SCOPES: Scope[] = ["roamify:read", "roamify:order", "roamify:manage"];

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export async function userIdFor(environment: Environment, token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${environment}\n${token}`));
  return [...new Uint8Array(digest)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function grantedScopes(values: string[]): Scope[] {
  const picked = new Set<Scope>(["roamify:read"]);
  for (const v of values) if ((SCOPES as readonly string[]).includes(v)) picked.add(v as Scope);
  return SCOPES.filter((s) => picked.has(s));
}

function defaultEnvironment(authRequest: AuthRequest): Environment {
  const resource = [authRequest.resource].flat().filter(Boolean).join(" ");
  return /\/mcp\/dev\b/.test(resource) ? "development" : "production";
}

interface PageState {
  details: ConsentDescription;
  handle: string;
  environment: Environment;
  scopes: Scope[];
  plugin: boolean;
  error?: string;
}

function page({ details, handle, environment, scopes, plugin, error }: PageState): string {
  const name = escape(details.clientName);
  const origin = details.clientDomain
    ? `Published by <strong>${escape(details.clientDomain)}</strong>.`
    : "This app registered itself, so its name is not verified.";
  const scopeRows = SCOPES.map((scope) => {
    const { label } = SCOPE_TEXT[scope];
    const detail = (plugin && PLUGIN_SCOPE_DETAIL[scope]) || SCOPE_TEXT[scope].detail;
    const read = scope === "roamify:read";
    return `<label class="row"><input type="checkbox" name="scope" value="${scope}"${
      read || scopes.includes(scope) ? " checked" : ""
    }${read ? " disabled" : ""}><span><strong>${label}</strong><br><small>${detail}</small></span></label>`;
  }).join("");
  const envRow = (env: Environment, label: string, host: string) =>
    `<label class="row"><input type="radio" name="environment" value="${env}"${
      environment === env ? " checked" : ""
    }><span><strong>${label}</strong><br><small>${host}</small></span></label>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Connect ${name} to Roamify</title>
<style>
  :root { color-scheme: light dark; --accent: #2563eb; }
  body { font: 15px/1.5 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; margin: 0; padding: 32px 16px; background: Canvas; color: CanvasText; }
  main { max-width: 480px; margin: 0 auto; }
  h1 { font-size: 22px; margin: 0 0 8px; }
  fieldset { border: 1px solid color-mix(in srgb, CanvasText 15%, transparent); border-radius: 10px; padding: 12px 14px; margin: 16px 0; }
  legend { font-weight: 600; padding: 0 4px; }
  .row { display: flex; gap: 10px; align-items: flex-start; padding: 6px 0; }
  .row input { margin-top: 4px; }
  small { opacity: .75; }
  input[type=password] { width: 100%; box-sizing: border-box; font: inherit; padding: 9px 10px; border-radius: 8px; border: 1px solid color-mix(in srgb, CanvasText 30%, transparent); background: Field; color: FieldText; }
  .error { background: color-mix(in srgb, #dc2626 15%, Canvas); border: 1px solid #dc2626; border-radius: 8px; padding: 10px 12px; }
  .warn { background: color-mix(in srgb, #d97706 15%, Canvas); border-radius: 8px; padding: 10px 12px; }
  .buttons { display: flex; gap: 10px; margin-top: 20px; }
  button { font: inherit; padding: 10px 18px; border-radius: 8px; border: 1px solid color-mix(in srgb, CanvasText 30%, transparent); background: transparent; color: inherit; cursor: pointer; }
  button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  a { color: var(--accent); }
</style>
</head>
<body>
<main>
<h1>Connect ${name} to your Roamify account</h1>
<p>${origin} After you allow it, access goes to <strong>${escape(details.redirectHost)}</strong>.</p>
${
  details.redirectIsLoopback
    ? `<p class="warn"><strong>This sends access to an app on your computer.</strong> Continue only if you just started connecting from it.</p>`
    : ""
}
${error ? `<p class="error" role="alert">${escape(error)}</p>` : ""}
<form method="post">
  <input type="hidden" name="handle" value="${escape(handle)}">
  <fieldset>
    <legend>Roamify API token</legend>
    <input type="password" name="token" autocomplete="off" required placeholder="Paste your API token" aria-label="Roamify API token">
    <p><small>Find it in the <a href="https://partner.getroamify.com" target="_blank" rel="noopener">Roamify Partner Portal</a> under Developer API. The portal shows the full key only once, when you create or rotate it. It is kept encrypted and used only to call the Roamify API for this connection. Rotating the token in the Partner Portal ends this connection.</small></p>
  </fieldset>
  <fieldset>
    <legend>Environment</legend>
    ${envRow("production", "Production", "api.getroamify.com")}
    ${envRow("development", "Development", "api-dev.getroamify.com, for testing")}
  </fieldset>
  <fieldset>
    <legend>What ${name} may do</legend>
    ${scopeRows}
    <p><small>Ordering, changing and revoking always ask you to confirm each call.</small></p>
  </fieldset>
  <div class="buttons">
    <button class="primary" name="decision" value="approve">Allow</button>
    <button name="decision" value="deny" formnovalidate>Deny</button>
  </div>
</form>
<p><small>Roamify MCP server ${VERSION} &middot; <a href="https://docs.getroamify.com" target="_blank" rel="noopener">Docs</a></small></p>
</main>
</body>
</html>`;
}

async function showPage(oauth: OAuthHelpers, authRequest: AuthRequest, state: Omit<PageState, "details" | "handle" | "plugin">, status = 200) {
  const details = await oauth.describeConsent(authRequest);
  const consent = await oauth.beginConsent(authRequest);
  consent.headers.set("content-type", "text/html; charset=utf-8");
  consent.headers.set("cache-control", "no-store");
  return new Response(page({ ...state, plugin: isPluginRequest(authRequest), details, handle: consent.handle }), { status, headers: consent.headers });
}

type TokenCheck = { ok: true } | { ok: false; message: string };

/** Checks the token against the chosen environment before issuing a grant. */
export async function checkToken(token: string, environment: Environment, env: Env, fetcher: typeof fetch = fetch): Promise<TokenCheck> {
  // The Partner Portal shows a key in full only once, then as "roamify_...1234" or "roamify_…1234".
  if (/^roamify_(\.{3}|\u2026)/.test(token)) {
    return {
      ok: false,
      message:
        "That is the shortened key that the Partner Portal shows, not the full one. Paste the key you saved when you created it. " +
        "If you no longer have it, rotate the key under Developer API to get a new one. Rotating stops the old key at once.",
    };
  }
  if (!/^[\x21-\x7e]{8,4096}$/.test(token)) {
    return { ok: false, message: "That doesn't look like an API token. Paste it again from the Partner Portal." };
  }
  const label = environment === "production" ? "Production" : "Development";
  let response: Response;
  try {
    response = await fetcher(
      new Request(`${apiBaseUrl(environment, env)}/api/balance`, {
        headers: { authorization: `Bearer ${token}`, accept: "application/json", "user-agent": `roamify-mcp/${VERSION}` },
      }),
    );
  } catch {
    return { ok: false, message: `Couldn't reach the Roamify ${label} API. Try again in a moment.` };
  }
  if (response.ok) return { ok: true };
  if (response.status === 403 && /ip address/i.test(await response.text().catch(() => ""))) {
    // The key is right. A new or rotated key keeps the same list, so copying it again cannot help.
    return {
      ok: false,
      message:
        `Roamify ${label} knows that key, but the key only works from the IP addresses on its allowlist, and this server is not one of them. ` +
        "Rotating the key keeps the list. Use a key without an IP allowlist, or ask Roamify support to remove the list from this one.",
    };
  }
  if ([401, 403, 404].includes(response.status)) {
    return {
      ok: false,
      message: `Roamify didn't accept that token for ${label}. Check that you copied the whole token and picked the environment it belongs to.`,
    };
  }
  return { ok: false, message: `The Roamify ${label} API answered with an error (HTTP ${response.status}). Try again in a moment.` };
}

export async function handleAuthorize(request: Request, env: Env & { OAUTH_PROVIDER: OAuthHelpers }): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  try {
    if (request.method === "GET") {
      const authRequest = await oauth.parseAuthRequest(request);
      const asked = grantedScopes(authRequest.scope ?? []);
      return await showPage(oauth, authRequest, {
        environment: defaultEnvironment(authRequest),
        scopes: asked.length > 1 ? asked : DEFAULT_SCOPES,
      });
    }

    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

    const form = await request.formData();
    const handle = String(form.get("handle") ?? "");
    if (form.get("decision") !== "approve") {
      const denied = await oauth.denyConsent(request, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }

    const scopes = grantedScopes(form.getAll("scope").map(String));
    const environment = parseEnvironment(String(form.get("environment") ?? "")) ?? "production";
    const token = String(form.get("token") ?? "").trim().replace(/^Bearer\s+/i, "");

    const approved = await oauth.approveConsent(request, handle, { scope: scopes });
    const check = await checkToken(token, environment, env);
    if (!check.ok) {
      // The handle is used up; start a fresh consent for the same request.
      return await showPage(oauth, approved.request, { environment, scopes, error: check.message }, 400);
    }

    const props: RoamifyProps = { roamifyToken: token, environment, scopes, via: "oauth" };
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: await userIdFor(environment, token),
      metadata: { environment, connectedAt: new Date().toISOString() },
      scope: scopes,
      props,
    });
    approved.headers.set("location", redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
    if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
      const message =
        error instanceof AuthorizationError
          ? `${error.description ?? "This sign-in link is not valid."} Start connecting again from your app.`
          : "This app could not be verified. Start connecting again from your app.";
      return new Response(escape(message), { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    throw error;
  }
}
