# Roamify for AI assistants

Ask your AI assistant about Roamify travel eSIMs: which plans fit a trip, what they cost, where they work, whether your phone supports eSIM, and how to set one up. It is free to use and needs no Roamify account.

This page is for travellers. If you sell eSIMs through the Roamify partner API, use the [partner MCP server](../README.md) instead.

## Connect

If Roamify is listed in your assistant's app directory, add it from there. In an assistant that accepts custom MCP servers, add this address and choose no authentication:

```
https://mcp.roamify.io/travel/v1
```

## Try asking

- Find a Roamify eSIM for 10 days in Japan with 10 GB.
- Which Roamify plans cover France, Italy and Spain for two weeks?
- Does my Pixel 8a support a Roamify eSIM?
- When should I install my Roamify eSIM, and how?
- Which top-ups fit the Roamify Europe plan with 1 GB for 7 days?
- How much data is left on my Roamify eSIM? Its number is 8944...

## Tools

Every tool is read-only. None can place an order, take payment or change anything.

| Tool | What it does | Inputs |
| --- | --- | --- |
| `search_travel_esims` | Finds plans for a trip. With several countries, returns only plans that work in all of them. | `countries` (required), `days`, `data_gb`, `unlimited_only`, `hotspot`, `calls`, `max_price_usd`, `currency`, `sort`, `limit` |
| `get_travel_esim` | One plan's details and every country it covers | `plan_id` (required), `currency` |
| `list_esim_destinations` | Countries, regions and global products on sale | `name`, `type` |
| `check_esim_device` | Looks up a phone, tablet or laptop on the compatible list | `device` (required) |
| `get_esim_setup_steps` | How to install, when to install, and what to try without a connection | `device_type` |
| `find_esim_top_ups` * | Top-ups that fit a plan, with prices | `plan_id` (required) |
| `check_esim_usage` * | Data, calls and texts left on one eSIM, whether it is active, when it ends, and what to do if it does not work | `iccid` (required) |

\* Not yet in Claude's directory listing. To use these two in Claude now, add the address above as a custom connector.

The eSIM's number (ICCID) is in the email from Roamify, in your Roamify dashboard, and in the phone's eSIM settings.

Prices are the retail prices on getroamify.com, in US dollars. Prices in another currency are converted and can change with the exchange rate. Results are kept for up to 10 minutes, so the plan's page always has the final price.

## Limits

- It covers Roamify plans only.
- It cannot see your Roamify account, orders or list of eSIMs. It can check one eSIM at a time, and only when you give its number.
- Anyone who has an eSIM's number can check its usage, as on getroamify.com. The answer never says whose eSIM it is, and never holds a QR code or activation code.
- You buy on [getroamify.com](https://www.getroamify.com/en/), not in the assistant. Each plan links to its own page there. In ChatGPT, plans also appear as cards with a View on Roamify button.
- An unlimited plan can slow down after heavy use. Its page gives the limit under fair use policy.

## Privacy

The app receives only what the assistant sends to a tool, such as countries, trip length, a phone model or an eSIM number. It does not ask for your name, email, location or payment details, it does not receive your conversation, and it does not store the requests it answers. Links to getroamify.com carry a tag that names the assistant, so Roamify can count visits. See the [Roamify privacy policy](https://www.getroamify.com/en/privacy-policy/).

## Help

Email [support@getroamify.com](mailto:support@getroamify.com) or use the [contact page](https://www.getroamify.com/en/contact/).
