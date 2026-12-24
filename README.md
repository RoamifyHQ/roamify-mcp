<p align="center">
  <img alt="Roamify" src="brand/readme-lockup-light.svg#gh-light-mode-only" width="280" />
  <img alt="Roamify" src="brand/readme-lockup-dark.svg#gh-dark-mode-only" width="280" />
</p>

<h1 align="center">Roamify MCP</h1>

<p align="center">
  Model Context Protocol server for the Roamify partner API<br />
  eSIMs · orders · usage · vouchers · refunds · insurance
</p>

<p align="center">
  <a href="https://docs.getroamify.com">Docs</a>
  ·
  <a href="https://docs.getroamify.com/mcp">MCP guide</a>
  ·
  <a href="https://partner.getroamify.com">Partner Portal</a>
  ·
  <a href="https://www.getroamify.com">Website</a>
  ·
  <a href="https://github.com/RoamifyHQ">GitHub</a>
</p>

A [Model Context Protocol](https://modelcontextprotocol.io) server for the [Roamify partner API](https://docs.getroamify.com). It lets AI assistants such as Claude, Cursor and VS Code browse eSIM packages, place and manage orders, check usage, look up exchange rates, and handle vouchers, refunds and travel insurance, all with your own Roamify API token.

It runs on Vercel at **https://mcp.roamify.io**. The server address is **`https://mcp.roamify.io/mcp`**. It uses the Streamable HTTP transport and keeps no session state.

Looking for travel eSIMs, not the partner API? See [Roamify for AI assistants](docs/traveller-app.md), a public, read-only server that needs no account.

## Connect

| Client | What to do |
| --- | --- |
| Claude (claude.ai and Claude Desktop) | Open Settings, Connectors, Add custom connector, and paste `https://mcp.roamify.io/mcp`. Claude opens a Roamify sign-in page where you paste your API token from the [Partner Portal](https://partner.getroamify.com), pick Production or Development, and choose what Claude may do. No other setup is needed. |
| Claude Code | Add the server with the command below, then run `/mcp` and sign in when it asks. |
| Cursor, VS Code and other clients with OAuth support | Add `https://mcp.roamify.io/mcp` as an HTTP server. The client opens the same sign-in page. |
| Clients without OAuth support, scripts and CI | Send your token in the header and skip the sign-in. |

**Claude Code**

```bash
claude mcp add --transport http roamify https://mcp.roamify.io/mcp
```

**Header token**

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

With a header token, pick Development with any one of these. Limit what the client may do with the scope header. All scopes are granted when that header is left out.

| Setting | Value |
| --- | --- |
| Development URL | `https://mcp.roamify.io/mcp/dev` |
| Environment header | `X-Roamify-Environment: development` |
| Environment query | `?environment=development` |
| Scope header | `X-Roamify-Scopes: roamify:read roamify:order` |

## How sign-in works

The server is its own OAuth 2.1 authorization server, built on Cloudflare's [`workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider). Clients register themselves through dynamic client registration, then send you to `/authorize`.

On that page you paste your Roamify API token, choose the environment and tick the scopes. The server checks the token against the Roamify API (`GET /api/balance`) before it issues anything, and shows an error if Roamify rejects it. A key with an IP allowlist doesn't work here, because the calls come from this server and not from your own addresses. The client then gets its own access and refresh tokens, never your Roamify token. Your Roamify token is kept encrypted in Redis with the grant, so only a valid access token can unlock it. Revoke the grant by signing out in the client, or rotate the API key in the Partner Portal.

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

| Guard | What it does |
| --- | --- |
| Confirmation at call time | Every tool outside `roamify:read` takes a `confirm` flag. Without `confirm: true` the server changes nothing and returns a summary for the assistant to show you, so the assistant has to ask before it orders, applies, refunds or revokes. |
| No double orders | Ordering tools require a `referenceId`. Roamify rejects a repeated `referenceId` with `409 Conflict`, so a retried call can't order twice. The tool description tells the assistant to look the order up instead of retrying with a new ID. |
| Balance check | Order summaries show your current balance and, for eSIM and top-up orders, the estimated total at current prices and whether the balance covers it. |
| Development environment | Test everything against `api-dev.getroamify.com` with a Development token before you use Production. |

## Tools

49 tools: one for each operation in the public API reference, plus seven that combine calls. Each API tool's inputs, descriptions and docs link come from the OpenAPI spec in [RoamifyHQ/roamify-docs](https://github.com/RoamifyHQ/roamify-docs).

**Large results.** Results are kept under 60,000 characters, which fits within Claude Code's default limit for MCP output. Anything larger is shortened by trimming its longest lists, never by cutting the JSON, and a `_truncated` note says what was left out. Use filters such as `country`, `countryCode` or `limit` to keep results small.

**Combined tools**

| Tool | Scope | What it does |
| --- | --- | --- |
| `find_esim_plans` | read | Ranks plans for a trip: countries, days, data, hotspot, price cap. With several countries, only plans that cover all of them. Shows price per GB and per day, full-speed data, activation and networks. |
| `get_esim_plan` | read | One plan's full details: coverage and networks per country, APN and setup, throttling, travel-date requirement, notes. |
| `check_device` | read | Whether a phone, tablet or watch is on the eSIM-compatible list, from a loosely written name like "galaxy s21+" |
| `find_top_ups` | read | An eSIM's usage and the top-ups it can take, filtered and cheapest first |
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
| `get_esim_packages` | `GET /api/esim/packages` | compact view, 10 destinations per page by default (50 with `days`, `gbs` or `isUnlimited`), empty destinations left out; `view: full` for the raw response |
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

## Traveller app

The same deployment serves a second, public MCP server for the app stores at `https://mcp.roamify.io/travel/v1`. Its tools are read-only, need no sign-in, and show the consumer catalogue and retail prices from `GET /api/esim/generic/packages`. A plan sold only to consumers appears there by itself.

In ChatGPT, `search_travel_esims` and `get_travel_esim` also draw plan cards. They follow the open [MCP Apps](https://modelcontextprotocol.io/docs/extensions/apps) standard and live in `src/travel/cards.ts`. The `cards` switch in `src/travel/channels.ts` turns them on for one store at a time.

It shares no tools, tokens or partner prices with the partner server at `/mcp`:

| | `/mcp` | `/travel/v1` |
| --- | --- | --- |
| For | Partners, through their API token | Travellers, no sign-in |
| Plans and prices | Partner catalogue | Consumer catalogue, retail prices |
| Can change things | Yes, within the scopes granted | No |
| Usage and top-ups | For the partner's own eSIMs | One eSIM by its number; top-ups by plan |

| Read | For |
| --- | --- |
| [docs/traveller-app.md](docs/traveller-app.md) | What it does, for travellers and store reviewers |
| [marketplace/README.md](marketplace/README.md) | Listing text and steps for Claude, ChatGPT, Gemini and Muse, and for the Roamify Partner app in ChatGPT |

## Development

Requires Node.js 22 or later.

```bash
npm install
npm run dev          # builds, then serves http://localhost:8787/mcp (sign-ins kept in memory)
npm test             # unit and end-to-end tests, including the OAuth flow (the Roamify API is mocked)
npm run build        # Vercel build into .vercel/output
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

The server runs on Vercel as one Node.js function. `npm run build` bundles it into `.vercel/output` with Vercel's Build Output API, and `vercel.json` tells Vercel to run that build. Every path goes to the one function.

**First setup in Vercel**

1. Add a new project and import `RoamifyHQ/roamify-mcp`. Leave the framework as Other; `vercel.json` sets the build.
2. Under Storage, add a Redis database from the Marketplace (Upstash for Redis has a free tier) and connect it to the project. It adds `KV_REST_API_URL` and `KV_REST_API_TOKEN`, which the server reads. `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` work too.
3. Under Settings, Domains, add `mcp.roamify.io`. Because `roamify.io` already uses Vercel, the record is added for you. If its DNS is elsewhere, add the CNAME that Vercel shows.
4. Deploy. After that, every push to `main` deploys, and pull requests get preview URLs.

Without Redis, header tokens still work and sign-in answers `503` until the store is added.

**Settings** (Environment Variables, all optional)

| Variable | Default | Use |
| --- | --- | --- |
| `DEFAULT_ENVIRONMENT` | `production` | API a header-token caller gets on `/mcp` when it doesn't choose |
| `REDIS_KEY_PREFIX` | `roamify-mcp:` | Prefix for every key, so the server can share a Redis database |
| `OPENAI_APPS_CHALLENGE` | token in `src/index.ts` | Replaces the OpenAI domain check token |
| `OPENAI_PARTNER_APPS_CHALLENGE` | token in `src/index.ts` | The same for the Roamify Partner app, served on `partner-mcp.roamify.io` only |
| `GOOGLE_CONNECTED_APPS_TOKENS` | none | Domain check token from Google Connected Console, comma-separated when there are several |

The server holds no Roamify credentials of its own.

**Plan.** Vercel's Hobby plan is for non-commercial use, so run this on the team's paid plan.

## Project layout

| Path | Role |
| --- | --- |
| `openapi/openapi.json` | Copy of the public API spec from roamify-docs |
| `scripts/sync-spec.mjs` | Refreshes that copy |
| `scripts/generate-tools.mjs` | Turns the spec into `src/generated/tools.ts` |
| `scripts/build-vercel.mjs` | Bundles the Vercel function |
| `src/vercel.ts` | Vercel entry: Node request in, web Response out, Redis store |
| `src/index.ts` | OAuth provider, routing, CORS |
| `src/redis-kv.ts` | OAuth storage on Redis |
| `src/authorize.ts` | Roamify sign-in and consent page |
| `src/server.ts` | MCP server: tool list, scopes, confirmation, tool calls |
| `src/extra-tools.ts` | `check_usage`, `diagnose_esim`, `search_docs` |
| `src/roamify.ts` | Builds and sends the Roamify API request |
| `src/environments.ts` | Production and Development API URLs |
| `src/travel/` | Traveller app: store addresses, retail catalogue, device list, usage and top-ups, plan cards, tools |
| `marketplace/` | Store listings and the two ChatGPT plugin packages |
| `test/` | Vitest tests |
