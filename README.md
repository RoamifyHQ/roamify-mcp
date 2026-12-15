# Roamify MCP server

A [Model Context Protocol](https://modelcontextprotocol.io) server for the [Roamify partner API](https://docs.getroamify.com). It lets AI assistants such as Claude, Cursor and VS Code browse eSIM packages, place and manage orders, check usage, look up exchange rates, handle vouchers, refunds and travel insurance, all with your own Roamify API token.

It runs on Cloudflare Workers at **https://mcp.roamify.io**.

## Endpoints

| URL | Roamify API |
| --- | --- |
| `https://mcp.roamify.io/mcp` | Production, `https://api.getroamify.com` |
| `https://mcp.roamify.io/dev/mcp` | Development, `https://api-dev.getroamify.com` |

You can also pick the environment with the `X-Roamify-Environment: production|development` header or `?environment=development` on the URL.

The server uses the Streamable HTTP transport and is stateless: each request is handled on its own, and the server stores nothing.

## Authentication

Send your Roamify API token (called API Key in the Roamify Partner Portal) as:

```
Authorization: Bearer <your token>
```

The server passes your token straight to the Roamify API for each call. It never stores or logs it, and it holds no token of its own. Use a Production token with `/mcp` and a Development token with `/dev/mcp`.

Listing tools works without a token, and so do the three tools for public data (health, eSIM countries, insurance countries).

## Connect a client

**Claude Code**

```bash
claude mcp add --transport http roamify https://mcp.roamify.io/mcp \
  --header "Authorization: Bearer $ROAMIFY_API_KEY"
```

**Cursor** (`~/.cursor/mcp.json`) or **VS Code** (`.vscode/mcp.json`, use `"servers"` and add `"type": "http"`)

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

**Claude Desktop and other clients that only run local servers**, through [`mcp-remote`](https://www.npmjs.com/package/mcp-remote):

```json
{
  "mcpServers": {
    "roamify": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://mcp.roamify.io/mcp", "--header", "Authorization:${AUTH_HEADER}"],
      "env": { "AUTH_HEADER": "Bearer YOUR_ROAMIFY_API_KEY" }
    }
  }
}
```

For Development, use `https://mcp.roamify.io/dev/mcp` and a Development token.

## Tools

There is one tool for each operation in the public API reference. Each tool's inputs, descriptions and docs link come from the OpenAPI spec in [RoamifyHQ/roamify-docs](https://github.com/RoamifyHQ/roamify-docs).

Read-only tools are marked `readOnlyHint`. Tools that charge your balance or change live data are marked `destructiveHint` and say so in their description, so clients ask you before running them.

**Health**

| Tool | API call | Notes |
| --- | --- | --- |
| `get_health` | `GET /api/health` | no token needed |

**eSIM Catalog**

| Tool | API call | Notes |
| --- | --- | --- |
| `get_esim_countries` | `GET /api/esim/countries` | no token needed |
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
| `get_insurance_countries` | `GET /api/insurance/countries` | no token needed |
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
npm run dev          # local server at http://localhost:8787/mcp
npm test             # unit and end-to-end tests (the Roamify API is mocked)
npm run typecheck
```

Try it with the MCP Inspector: `npx @modelcontextprotocol/inspector`, then connect to `http://localhost:8787/mcp` with the Streamable HTTP transport and an `Authorization` header.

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

- `CLOUDFLARE_API_TOKEN`: a Cloudflare API token made from the "Edit Cloudflare Workers" template, with access to the account and to the `roamify.io` zone.
- `CLOUDFLARE_ACCOUNT_ID`: the account ID shown on the Cloudflare dashboard.

Every push to `main` then runs the tests and deploys. You can also run the Deploy workflow by hand. Without the secrets, the deploy step is skipped.

**From your machine.**

```bash
npx wrangler login
npm run deploy
```

**Settings.** `DEFAULT_ENVIRONMENT` in `wrangler.jsonc` sets which API `/mcp` uses when the caller doesn't choose (default `production`). The server needs no secrets.

Workers Free covers 100,000 requests a day. Each MCP message is one request.

## Project layout

```
openapi/openapi.json        copy of the public API spec from roamify-docs
scripts/sync-spec.mjs       refreshes that copy
scripts/generate-tools.mjs  turns the spec into src/generated/tools.ts
src/index.ts                Worker entry: routing, CORS, MCP transport
src/server.ts               MCP server: tool list and tool calls
src/roamify.ts              builds and sends the Roamify API request
src/environments.ts         Production and Development API URLs
test/                       Vitest tests
```
