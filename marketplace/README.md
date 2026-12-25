# Publishing the Roamify apps

There are two apps. **Roamify** is for travellers: consumer plans and retail prices, no sign-in. **Roamify Partner** is for resellers and developers: the partner API, with a partner account. Roamify Partner is packaged for ChatGPT, [below](#chatgpt-roamify-partner).

Roamify is one read-only MCP server with four store listings. Each store has its own address, so its rules and visits stay separate.

| Store | Submit at | MCP server URL | Plan cards |
| --- | --- | --- | --- |
| Claude | [claude.ai/directory/manage](https://claude.ai/directory/manage) | `https://mcp.roamify.io/travel/v1/claude` | No |
| ChatGPT | [platform.openai.com/plugins](https://platform.openai.com/plugins) | `https://mcp.roamify.io/travel/v1/chatgpt` | Yes |
| Gemini | [connected.google.com/console](https://connected.google.com/console) | `https://mcp.roamify.io/travel/v1/gemini` | No |
| Muse | [platform.muse.ai](https://platform.muse.ai) | `https://mcp.roamify.io/travel/v1/muse` | No |

**Links to getroamify.com.** Every store links a plan to its own page, which describes the plan and is where the traveller can buy it. No store gets a link to the cart or checkout. [OpenAI's plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines), section 5.1, allow commerce for physical goods only and rule out links to a checkout page, so the ChatGPT listing says plainly what the button opens. If a reviewer objects, set `purchaseLinks` to `false` for `chatgpt` in `src/travel/channels.ts`: the cards then have no button. Update the test and `openai/plugin.json` too.

**Plan cards.** Only ChatGPT has them. To turn them on for another store, set `cards` to `true` for it, then have that store review the tools again.

**Adding a tool.** New tools go on `/travel/v1`. Each store lists the tools it reviewed, so update the listing at the same time. To hold a tool back for one store, use its switch in `src/travel/channels.ts`.

**Changing a tool.** Google and Muse review a snapshot of the tools. A change to a tool's name, inputs or meaning needs a new version, such as `/travel/v2`.

**After Claude approves the listing.** Set `ownedEsimTools` to `true` for `claude` in `src/travel/channels.ts` and update the test. In the same step, edit the listing: add `check_esim_usage` and `find_esim_top_ups`, and replace the last sentence of the description with "The connector cannot place orders, take payment, or see your Roamify account or orders. To check the data left on an eSIM, it needs that eSIM's number." Then remove the note about Claude from `docs/traveller-app.md`.

## Shared details

| Field | Value |
| --- | --- |
| Name | Roamify |
| Publisher | The verified company name in each store's account |
| Website | https://www.getroamify.com/en/ |
| Documentation | https://github.com/RoamifyHQ/roamify-mcp/blob/main/docs/traveller-app.md |
| Support | https://www.getroamify.com/en/contact/ and support@getroamify.com |
| Privacy policy | https://www.getroamify.com/en/privacy-policy/ |
| Terms | https://www.getroamify.com/en/terms-and-conditions/ |
| Icon | `openai/assets/icon.png` (512 x 512 PNG) |
| Authentication | None. No test account is needed. |
| Data | Reads only. Roamify's own API and website. No health data, ads or sponsored content. |
| Test eSIM | `check_esim_usage` needs a real eSIM number. Give reviewers one from a Roamify test order, in the store's private notes only. |

## Claude

| Field | Value |
| --- | --- |
| Connector type | MCP connector, no authentication |
| One-liner | Find Roamify travel eSIM plans for any trip, check that your phone supports eSIM, and get setup steps. |
| Category | Travel |
| Reads or writes | Reads only |
| What users need first | Nothing. No Roamify account or plan. |
| API ownership | Roamify's own API |

Description:

> Plan mobile data for a trip with Roamify travel eSIMs. Say where you are going, for how long and how much data you need, and Claude looks up the Roamify plans that fit, with retail prices, coverage and the local networks. For a trip through several countries it finds the regional and global plans that work in all of them. It can also list the places Roamify covers, look up your phone on Roamify's list of eSIM-compatible devices, and give setup steps and fixes for an eSIM that does not connect.
>
> Every tool is read-only. To buy, you open the plan's link and pay on getroamify.com. The connector cannot place orders, take payment, or see your Roamify account, orders or eSIMs.

Use cases:

1. Find a Roamify eSIM for 10 days in Japan with 10 GB.
2. Which Roamify plans cover France, Italy and Spain for two weeks?
3. Can my iPhone 13 mini use a Roamify eSIM, and how do I set it up?

Reviewer instructions: connect to the URL with no authentication and run the use cases above. No account, credentials or setup are needed.

## ChatGPT

The directory shows the verified business as the developer, whatever `developerName` says. A connector that someone adds by hand in ChatGPT is not the listing: it shows that person's name.

1. Complete business verification in [organization settings](https://platform.openai.com/settings/organization/general).
2. Run `npm run pack:chatgpt` and upload `marketplace/roamify-chatgpt.zip`. It fills in the listing, five positive and three negative test cases, and the release notes.
3. Under MCP, connect the server and select **Verify Domain**. The token is built into `src/index.ts` and served at `https://mcp.roamify.io/.well-known/openai-apps-challenge`. If the portal issues a new one, change it there.
4. Add a video of the test cases under Review information. [demo/roamify-chatgpt-demo.mp4](demo/roamify-chatgpt-demo.mp4) shows version 1.2.0 against the live server, with the plan cards. Record it again when the test cases change, and keep the file name so the link in the portal stays valid.
5. Submit, then publish after approval. To replace a version that is still in review, cancel the review first.

## ChatGPT: Roamify Partner

A second plugin, for partners. It uses the partner server at `/mcp`, with sign-in.

1. In Vercel, add the domain `partner-mcp.roamify.io` to this project. It is the same server. OpenAI checks one plugin per hostname, and `mcp.roamify.io` already holds the check for Roamify. Partners who use `mcp.roamify.io/mcp` today are not affected.
2. Run `npm run pack:chatgpt-partner` and upload `marketplace/roamify-partner-chatgpt.zip` as a new plugin.
3. Under MCP, select **Connect**, then **Verify Domain**. The token is built into `src/index.ts`. If the portal issues a new one, change it there.
4. In Review details, give OpenAI a test account: the API token of a partner account made for review, on the Development environment, with sample orders and some balance. The reviewer pastes it on the sign-in page and selects Development. Never put it in this repository or in the package.
5. Add a video of the test cases under Review information. [demo/roamify-partner-chatgpt-demo.mp4](demo/roamify-partner-chatgpt-demo.mp4) shows version 1.0.0: the sign-in page and every test case, on the same server code with a sample partner account.
6. Submit, then publish after approval.

On `partner-mcp.roamify.io` the server leaves out `create_insurance_order` and `apply_insurance`. OpenAI's [guidelines](https://developers.openai.com/plugins/plugin-guidelines) don't let plugins collect government identifiers, and issuing a policy takes the traveller's ID or passport number. The list is in `src/partner-plugin.ts`. `mcp.roamify.io/mcp` keeps every tool.

To change anything while a version is in review, select **Cancel review**, deploy, select **Rescan** under MCP, and submit again.

## Gemini

The preview needs an application first: [apply here](https://connected.google.com/console/help/?apply).

| Field | Value |
| --- | --- |
| Description | Find Roamify travel eSIM plans for your trip, check that your phone supports eSIM, and get setup steps. |
| Capabilities | Search travel eSIM plans by country, trip length and data; See plan coverage and local networks; Check eSIM device compatibility; Check data left and find top-ups; Get eSIM setup steps |
| Example prompts | @Roamify find an eSIM for 10 days in Japan with 10 GB; @Roamify which plans cover France, Italy and Spain; Can my Pixel 8a use a Roamify eSIM |
| Authentication | No |

Domain check: put the token from the console in `GOOGLE_CONNECTED_APPS_TOKENS` in Vercel, redeploy, and check `https://mcp.roamify.io/.well-known/google-connected-apps`. The category and connection type cannot be changed later.

## Muse

| Field | Value |
| --- | --- |
| Connection type | Existing MCP |
| Accepts payments | No |
| Access requirements | None. No account, plan or regional limit. |
| API or MCP docs | The documentation link above |
| Example prompts | Same as Claude's use cases |

Domain check: the form gives a file to publish on this host. It is built into `src/index.ts` and served at `https://mcp.roamify.io/.well-known/muse-challenge/<token>`. Select **Verify file** once it is live. If the form issues a new token, change it there.

**Tool classes.** All seven tools are Read: `search_travel_esims`, `get_travel_esim`, `list_esim_destinations`, `check_esim_device`, `get_esim_setup_steps`, `check_esim_usage`, `find_esim_top_ups`. None writes, sends or pays.

**How it improves on browsing.** One request filters the live catalogue by trip length, data, hotspot and price, and for several countries returns only plans that work in every one.

**Data processing.** Receives tool inputs only (countries, trip length, data amount, device model, plan id, and an eSIM number when someone asks about their data). No name, email, location or payment details are asked for. The eSIM number is used for that one lookup: it is not stored or logged by the app, and only its last four digits are returned.
