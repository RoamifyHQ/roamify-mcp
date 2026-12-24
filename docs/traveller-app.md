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

## Tools

Every tool is read-only. None can place an order, take payment or change anything.

| Tool | What it does | Inputs |
| --- | --- | --- |
| `search_travel_esims` | Finds plans for a trip. With several countries, returns only plans that work in all of them. | `countries` (required), `days`, `data_gb`, `unlimited_only`, `hotspot`, `calls`, `max_price_usd`, `currency`, `sort`, `limit` |
| `get_travel_esim` | One plan's details and every country it covers | `plan_id` (required), `currency` |
| `list_esim_destinations` | Countries, regions and global products on sale | `name`, `type` |
| `check_esim_device` | Looks up a phone, tablet or laptop on the compatible list | `device` (required) |
| `get_esim_setup_steps` | How to install, when to install, and what to try without a connection | `device_type` |

Prices are the retail prices on getroamify.com, in US dollars. Prices in another currency are converted and can change with the exchange rate. Results are kept for up to 10 minutes, so the plan's page always has the final price.

## Limits

- It covers Roamify plans only.
- It cannot see your Roamify account, orders, eSIMs or data use.
- You buy on [getroamify.com](https://www.getroamify.com/en/). In ChatGPT the app gives plan information without purchase links.
- An unlimited plan can slow down after heavy use. Its page gives the limit under fair use policy.

## Privacy

The app receives only what the assistant sends to a tool, such as countries, trip length or a phone model. It does not ask for your name, email, location or payment details, it does not receive your conversation, and it does not store the requests it answers. Links to getroamify.com carry a tag that names the assistant, so Roamify can count visits. See the [Roamify privacy policy](https://www.getroamify.com/en/privacy-policy/).

## Help

Email [support@getroamify.com](mailto:support@getroamify.com) or use the [contact page](https://www.getroamify.com/en/contact/).
