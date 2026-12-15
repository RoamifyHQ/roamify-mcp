# Roamify MCP server

A [Model Context Protocol](https://modelcontextprotocol.io) server for the [Roamify partner API](https://docs.getroamify.com). It lets AI assistants such as Claude, Cursor and VS Code browse eSIM packages, place and manage orders, check usage, look up exchange rates, handle vouchers, refunds and travel insurance, all with your own Roamify API token.

It runs on Cloudflare Workers at **https://mcp.roamify.io**.

## Connect

The server address is **`https://mcp.roamify.io/mcp`**. It uses the Streamable HTTP transport and keeps no session state.

**Claude (claude.ai and Claude Desktop).** Open Settings, Connectors, Add custom connector, and paste `https://mcp.roamify.io/mcp`. Claude opens a Roamify sign-in page where you paste your API token from the [Partner Portal](https://partner.getroamify.com), pick Production or Development, and choose what Claude may do. No other setup is needed.

**Claude Code**

```bash
claude mcp add --transport http roamify https://mcp.roamify.io/mcp
```

Then run `/mcp` in Claude Code and sign in when it asks.

**Cursor, VS Code and other clients with OAuth support.** Add `https://mcp.roamify.io/mcp` as an HTTP server. The client opens the same sign-in page.

**Clients without OAuth support, scripts and CI.** Send your token in the header instead and skip the sign-in:

```json
{
  "mcpServers": {
    "roamify": {
      "url": "https://mcp.roamify.io/mcp",
      "headers": { "Authorization": "Bearer YOUR_ROAMIFY_API_KEY" }
    }
  }
}
```

With a header token, pick Development with `https://mcp.roamify.io/mcp/dev`, the `X-Roamify-Environment: development` header or `?environment=development`, and limit what the client may do with `X-Roamify-Scopes: roamify:read roamify:order` (all scopes when left out).

## How sign-in works

The server is its own OAuth 2.1 authorization server, built on Cloudflare's [`workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider). Clients register themselves (dynamic client registration, or a client ID metadata document), then send you to `/authorize`.

On that page you paste your Roamify API token, choose the environment and tick the scopes. The server checks the token against the Roamify API (`GET /api/balance`) before it issues anything, and shows an error if Roamify rejects it. The client then gets its own access and refresh tokens, never your Roamify token. Your Roamify token is kept encrypted in Workers KV with the grant, so only a valid access token can unlock it. Revoke the grant by signing out in the client, or rotate the API key in the Partner Portal.

With a header token, the server passes it to the Roamify API for each call and stores nothing.

## Scopes

| Scope | What it allows |
| --- | --- |
| `roamify:read` | Look up packages, orders, eSIMs, usage, balance, vouchers, refunds, insurance and exchange rates. Always on. |
| `roamify:order` | Place eSIM, instant, top-up, voucher and insurance orders. These charge your Roamify balance. |
| `roamify:manage` | Apply eSIM and insurance profiles, create install links, send install SMS, and create or cancel refund requests. |
| `roamify:destructive` | Revoke vouchers. This can't be undone. |

Tools outside the granted scopes are hidden from the client.

## Safety

- **Confirmation at call time.** Every tool outside `roamify:read` takes a `confirm` flag. Without `confirm: true` the server changes nothing and returns a summary for the assistant to show you, so the assistant has to ask before it orders, applies, refunds or revokes.
- **No double orders.** Ordering tools require a `referenceId`. Roamify rejects a repeated `referenceId` with `409 Conflict`, so a retried call can't order twice. The tool description tells the assistant to look the order up instead of retrying with a new ID.
- **Development environment.** Test everything against `api-dev.getroamify.com` with a Development token before you use Production.

## Tools

45 tools: one for each operation in the public API reference, plus three that combine calls. Each API tool's inputs, descriptions and docs link come from the OpenAPI spec in [RoamifyHQ/roamify-docs](https://github.com/RoamifyHQ/roamify-docs).

**Combined tools**

| Tool | Scope | What it does |
| --- | --- | --- |
| `check_usage` | read | Data usage for up to 10 eSIMs in one call |
| `diagnose_esim` | read | eSIM details, recent events, usage and package history in one call, for support questions |
| `search_docs` | none | Searches the Roamify docs and returns matching sections with links. Works without a token. |

In the tables below, "charges your balance" means `roamify:order`, "cannot be undone" on revoke means `roamify:destructive`, and every other write needs `roamify:manage`.

**Health**

| Tool | API call | Notes |
| --- | --- | --- |
| `get_health` | `GET /api/health` | public data |

**eSIM Catalog**

| Tool | API call | Notes |
| --- | --- | --- |
| `get_esim_countries` | `GET /api/esim/countries` | public data |
| `get_esim_packages` | `GET /api/esim/packages` |  |
| `get_compatible_devices` | `GET /api/compatible-devices` |  |

**Orders**

| Tool | API call | Notes |
| --- | --- | --- |
| `get_esim_order` | `GET /api/esim/order` |  |
| `create_esim_order` | `POST /api/esim/order` | charges your balance |
| `create_top_up_order` | `POST /api/esim/order/topup` | charges your balance |
| `create_instant_esim_order` | `POST /api/esim/order/instant` | charges your balance |
| `list_esim_orders` | `GET /api/esim/orders` |  |

**eSIMs**

| Tool | API call | Notes |
| --- | --- | --- |
| `apply_esim_profile` | `POST /api/esim/apply` | cannot be undone |
| `get_esim_usage` | `GET /api/esim/usage` |  |
| `get_esim_usage_details` | `GET /api/esim/usage/details` |  |
| `get_compatible_top_up_packages` | `GET /api/esim/topup/packages` |  |
| `get_esim_packages_history` | `GET /api/esim/history` |  |
| `get_esim` | `GET /api/esim` |  |
| `list_esims` | `GET /api/esims` |  |
| `send_esim_sms` | `POST /api/esim/sms` | cannot be undone |
| `create_esim_link` | `POST /api/esim/link` |  |
| `get_esim_events` | `GET /api/esim/events` |  |

**Balance**

| Tool | API call | Notes |
| --- | --- | --- |
| `get_balance` | `GET /api/balance` |  |

**Vouchers**

| Tool | API call | Notes |
| --- | --- | --- |
| `list_vouchers` | `GET /api/esim/vouchers` |  |
| `create_vouchers` | `POST /api/esim/vouchers` | charges your balance |
| `get_voucher` | `GET /api/esim/voucher/{voucherId}` |  |
| `get_voucher_by_code` | `GET /api/esim/voucher/code/{code}` |  |
| `revoke_voucher` | `PUT /api/esim/voucher/{voucherId}/revoke` | cannot be undone |

**Refunds**

| Tool | API call | Notes |
| --- | --- | --- |
| `get_refund_request` | `GET /api/refund` |  |
| `create_refund_request` | `POST /api/refund` |  |
| `create_bulk_refund_requests` | `POST /api/refund/bulk` |  |
| `list_refund_requests` | `GET /api/refunds` |  |
| `cancel_refund_request` | `PUT /api/refund/{refundId}/cancel` |  |

**Insurance**

| Tool | API call | Notes |
| --- | --- | --- |
| `get_insurance_countries` | `GET /api/insurance/countries` | public data |
| `get_insurance_packages` | `GET /api/insurance/packages` |  |
| `get_insurance_package` | `GET /api/insurance/package` |  |
| `get_insurance_order` | `GET /api/insurance/order` |  |
| `create_insurance_order` | `POST /api/insurance/order` | charges your balance |
| `list_insurance_orders` | `GET /api/insurance/orders` |  |
| `apply_insurance` | `POST /api/insurance/apply` | cannot be undone |
| `get_insurance_policy` | `GET /api/insurance/policy` |  |
| `list_insurance_policies` | `GET /api/insurance/policies` |  |

**Exchange Rates**

| Tool | API call | Notes |
| --- | --- | --- |
| `get_currencies` | `GET /api/currencies` |  |
| `get_exchange_rates` | `GET /api/rates` |  |

**Affiliate**

| Tool | API call | Notes |
| --- | --- | --- |
| `get_affiliate_packages` | `GET /api/esim/{partnerSlug}/packages` |  |

Large results are cut at 100,000 characters. Use filters such as `country`, `countryCode` or `limit` to keep results small.

## Development

Requires Node.js 20 or later.

```bash
npm install
npm run dev          # local server
npm test             # unit and end-to-end tests, including the OAuth flow (the Roamify API is mocked)
npm run typecheck
```

Try it with the MCP Inspector: `npx @modelcontextprotocol/inspector`, then connect to the local `/mcp` URL with the Streamable HTTP transport and an `Authorization` header.

### Updating the tools when the API changes

The tools are generated from the OpenAPI spec, so the docs stay the single source of truth.

```bash
npm run sync-spec    # copy public/openapi.json from roamify-docs (develop branch)
npm run generate     # rebuild src/generated/tools.ts
npm test
```

Commit `openapi/openapi.json` and `src/generated/tools.ts` together. CI fails if the generated file is out of date.

## Deploying

The Worker is configured in `wrangler.jsonc` and served on the custom domain `mcp.roamify.io`. The `roamify.io` zone has to be in the same Cloudflare account. Cloudflare then creates the DNS record and certificate on the first deploy. If `mcp.roamify.io` already has a DNS record, delete it first, because a custom domain can't replace an existing record.

**From GitHub Actions (recommended).** Add two repository secrets under Settings, Secrets and variables, Actions:

- `CLOUDFLARE_API_TOKEN`: a Cloudflare API token made from the "Edit Cloudflare Workers" template, with access to the account and to the `roamify.io` zone. The template includes Workers KV, which the first deploy uses to create the `OAUTH_KV` namespace.
- `CLOUDFLARE_ACCOUNT_ID`: the account ID shown on the Cloudflare dashboard.

Every push to `main` then runs the tests and deploys. You can also run the Deploy workflow by hand. Without the secrets, the deploy step is skipped.

**From your machine.**

```bash
npx wrangler login
npm run deploy
```

**Settings.** `DEFAULT_ENVIRONMENT` in `wrangler.jsonc` sets which API a header-token caller gets on `/mcp` when it doesn't choose (default `production`). The `OAUTH_KV` namespace holds OAuth clients and grants and is created on the first deploy. The server needs no secrets.

Workers Free covers 100,000 requests a day. Each MCP message is one request.

## Project layout

```
openapi/openapi.json        copy of the public API spec from roamify-docs
scripts/sync-spec.mjs       refreshes that copy
scripts/generate-tools.mjs  turns the spec into src/generated/tools.ts
src/index.ts                Worker entry: OAuth provider, routing, CORS
src/authorize.ts            Roamify sign-in and consent page
src/server.ts               MCP server: tool list, scopes, confirmation, tool calls
src/extra-tools.ts          check_usage, diagnose_esim, search_docs
src/roamify.ts              builds and sends the Roamify API request
src/environments.ts         Production and Development API URLs
test/                       Vitest tests
```
