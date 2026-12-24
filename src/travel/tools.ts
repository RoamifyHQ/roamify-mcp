import { ToolInputError } from "../roamify";
import {
  findPlan,
  fold,
  listDestinations,
  plansCovering,
  plansOf,
  planUrl,
  resolvePlace,
  type CatalogueOptions,
  type Destination,
  type Plan,
} from "./catalogue";
import { cardsToolMeta, flagUrl, MAX_CARDS } from "./cards";
import type { Channel } from "./channels";
import { checkDevice } from "./devices";
import { checkUsage, listTopUps } from "./owned-esim";

export interface TravelContext extends CatalogueOptions {
  channel: Channel;
  /** Filled in as plans are described, for the cards: a flag's address by plan_id. */
  flags?: Record<string, string>;
}

export interface TravelTool {
  name: string;
  title: string;
  description: string;
  /** What the store needs to draw the result as cards, where the channel has them. */
  cards?: ReturnType<typeof cardsToolMeta>;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
  run(args: Record<string, unknown>, ctx: TravelContext): Promise<unknown>;
}

/** Every tool only reads what getroamify.com shows anyone: the catalogue, the device list, top-ups, and one eSIM's usage by its number. */
export const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const MAX_COUNTRIES = 10;
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 15;
const HELP_CENTER = "https://www.getroamify.com/en/help/";

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const positive = (v: unknown, name: string): number | undefined => {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new ToolInputError(`${name} must be a number above 0.`);
  return n;
};

const CURRENCY_INPUT = {
  type: "string",
  description: "Three-letter currency code to also show prices in, such as EUR, CAD or JPY. Prices are always given in USD.",
};

function readCurrency(value: unknown): string | undefined {
  const code = text(value).toUpperCase();
  if (!code || code === "USD") return undefined;
  if (!/^[A-Z]{3}$/.test(code)) throw new ToolInputError("currency must be a three-letter code such as EUR.");
  return code;
}

const buying = (channel: Channel) =>
  channel.purchaseLinks
    ? "To buy, the traveller opens the plan's link and pays on getroamify.com. This app cannot place orders or take payment."
    : "This app gives plan information only. It does not sell plans, place orders or take payment.";

function networksIn(destination: Destination, codes: string[]) {
  const wanted = destination.coverage.filter((c) => codes.includes(c.code));
  if (wanted.length === 0) return undefined;
  return Object.fromEntries(
    wanted.map((c) => [c.name, [c.carriers.join(", "), c.networks.join("/")].filter(Boolean).join(" ") || "Covered"]),
  );
}

function describe(destination: Destination, plan: Plan, ctx: TravelContext, codes: string[], currency?: string) {
  const gb = plan.dataMb ? plan.dataMb / 1024 : undefined;
  const local = currency ? plan.prices[currency] : undefined;
  if (ctx.flags) ctx.flags[plan.id] = flagUrl(destination);
  return {
    plan_id: plan.id,
    name: `${destination.name} eSIM, ${plan.dataLabel}${plan.unlimited ? " data" : ""}, ${plan.days} ${plan.days === 1 ? "day" : "days"}`,
    covers: destination.type === "country" ? destination.name : `${destination.name} (${destination.coverage.length} countries and territories)`,
    data: plan.dataLabel,
    days: plan.days,
    price_usd: plan.priceUsd,
    ...(currency && local ? { [`price_${currency.toLowerCase()}`]: local } : {}),
    price_per_gb_usd: gb ? round(plan.priceUsd / gb) : undefined,
    hotspot: plan.hotspot,
    calls: plan.calls,
    texts: plan.sms,
    can_top_up: plan.topUp,
    id_check_required: plan.idCheck || undefined,
    networks: networksIn(destination, codes),
    link: ctx.channel.purchaseLinks ? planUrl(destination.slug, plan.id, ctx.channel.id) : undefined,
  };
}

interface Row {
  destination: Destination;
  plan: Plan;
}

const SORTS = ["price", "price_per_gb", "most_data", "longest"] as const;
type Sort = (typeof SORTS)[number];

function compare(sort: Sort) {
  const price = (r: Row) => r.plan.priceUsd;
  const gb = (r: Row) => (r.plan.unlimited ? Infinity : (r.plan.dataMb ?? 0) / 1024);
  const perGb = (r: Row) => (r.plan.dataMb ? price(r) / (r.plan.dataMb / 1024) : Infinity);
  const by = (a: number, b: number) => (a === b ? 0 : a < b ? -1 : 1);
  const tie = (a: Row, b: Row) => by(price(a), price(b)) || by(gb(b), gb(a)) || by(b.plan.days, a.plan.days);
  return (a: Row, b: Row): number => {
    if (sort === "price_per_gb") return by(perGb(a), perGb(b)) || tie(a, b);
    if (sort === "most_data") return by(gb(b), gb(a)) || tie(a, b);
    if (sort === "longest") return by(b.plan.days, a.plan.days) || tie(a, b);
    return tie(a, b);
  };
}

const searchTravelEsims: TravelTool = {
  name: "search_travel_esims",
  title: "Search Roamify travel eSIMs",
  description:
    "Find Roamify prepaid eSIM data plans for a trip. Give the countries (or one region, such as Europe) and, when known, " +
    "the trip length, the data needed and other needs. For several countries it returns only plans that work in all of them. " +
    "Returns a short list with data, days, retail price in USD, hotspot use and the networks in the countries asked for. After a " +
    "region search, get_travel_esim lists the networks in each country. Use it when someone asks about Roamify plans or wants a " +
    "travel eSIM or mobile data abroad. It does not place orders.",
  cards: cardsToolMeta("Finding eSIM plans", "Found eSIM plans"),
  inputSchema: {
    type: "object",
    properties: {
      countries: {
        type: "array",
        items: { type: "string" },
        minItems: 1,
        maxItems: MAX_COUNTRIES,
        description: 'Every country on the trip, by name or two-letter code, such as ["Japan", "KR"]. Or a single region, such as ["Europe"].',
      },
      days: { type: "integer", minimum: 1, maximum: 365, description: "Trip length in days. Only plans that last at least this long are returned." },
      data_gb: { type: "number", exclusiveMinimum: 0, description: "Data needed for the whole trip, in GB. Unlimited plans also match." },
      unlimited_only: { type: "boolean", description: "Only unlimited data plans." },
      hotspot: { type: "boolean", description: "Only plans that allow sharing data as a hotspot." },
      calls: { type: "boolean", description: "Only plans that include voice calls. Most plans are data only." },
      max_price_usd: { type: "number", exclusiveMinimum: 0, description: "Highest price in USD." },
      currency: CURRENCY_INPUT,
      sort: { type: "string", enum: [...SORTS], description: "price (default, cheapest first), price_per_gb, most_data or longest." },
      limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT, description: `How many plans to return. Default ${DEFAULT_LIMIT}.` },
    },
    required: ["countries"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const raw = Array.isArray(args.countries) ? args.countries : [args.countries];
    const inputs = [...new Set(raw.map(text).filter(Boolean))];
    if (inputs.length === 0 || inputs.length > MAX_COUNTRIES) {
      throw new ToolInputError(`countries must list 1 to ${MAX_COUNTRIES} countries, or one region.`);
    }
    const days = positive(args.days, "days");
    const dataGb = positive(args.data_gb, "data_gb");
    const maxPrice = positive(args.max_price_usd, "max_price_usd");
    const currency = readCurrency(args.currency);
    const sort = SORTS.includes(args.sort as Sort) ? (args.sort as Sort) : "price";
    const limit = Math.min(ctx.channel.cards ? MAX_CARDS : MAX_LIMIT, Math.floor(positive(args.limit, "limit") ?? DEFAULT_LIMIT) || 1);

    const places = await Promise.all(inputs.map((i) => resolvePlace(i, ctx)));
    const products = places.filter((p) => p.kind === "product");
    if (products.length > 0 && places.length > 1) {
      throw new ToolInputError(`Search "${products[0].name}" on its own, or list the countries of the trip one by one.`);
    }

    let destinations: Destination[];
    let codes: string[] = [];
    const [first] = places;
    if (first.kind === "product") {
      destinations = (await Promise.all(first.destinations.map((d) => plansOf(d.code, ctx)))).flat();
    } else {
      codes = [...new Set(places.flatMap((p) => (p.kind === "country" ? [p.code] : [])))];
      const covering = await plansCovering(first.code, ctx);
      destinations = covering.filter((d) => codes.every((code) => d.coverage.some((c) => c.code === code)));
    }

    const rows: Row[] = destinations.flatMap((destination) => destination.plans.map((plan) => ({ destination, plan })));
    const names = places.map((p) => p.name);
    const base = { trip: names.join(", "), ...(days ? { days } : {}), ...(dataGb ? { data_gb: dataGb } : {}) };
    if (rows.length === 0) {
      return {
        ...base,
        plans_found: 0,
        plans: [],
        note:
          codes.length > 1
            ? "No single Roamify plan covers every country on this trip. Search each country on its own, or fewer at a time."
            : `Roamify has no plan on sale for ${names[0]} right now.`,
      };
    }

    const fits = rows.filter(({ plan }) => {
      if (days && plan.days < days) return false;
      if (args.unlimited_only === true && !plan.unlimited) return false;
      if (args.hotspot === true && !plan.hotspot) return false;
      if (args.calls === true && !plan.calls) return false;
      if (maxPrice && plan.priceUsd > maxPrice) return false;
      return !dataGb || plan.unlimited || (plan.dataMb ?? 0) >= dataGb * 1024;
    });
    if (fits.length === 0) {
      const longest = Math.max(...rows.map((r) => r.plan.days));
      return {
        ...base,
        plans_found: 0,
        plans: [],
        note:
          `Roamify has ${rows.length} plans for ${names.join(" and ")}, but none meet every filter. ` +
          `The longest lasts ${longest} days and the cheapest costs ${Math.min(...rows.map((r) => r.plan.priceUsd))} USD. Loosen a filter and search again.`,
      };
    }

    const shown = fits.sort(compare(sort)).slice(0, limit);
    // A region's plans share one long coverage list, so it is given once per product, not on every plan.
    const regions = first.kind === "product" ? [...new Set(shown.map((r) => r.destination))] : [];
    const missingCurrency = currency && !shown.some((r) => r.plan.prices[currency]);
    return {
      ...base,
      plans_found: fits.length,
      sorted_by: sort,
      plans: shown.map((r) => describe(r.destination, r.plan, ctx, codes, currency)),
      ...(regions.length
        ? { networks_by_product: Object.fromEntries(regions.map((d) => [d.name, networksIn(d, d.coverage.map((c) => c.code))])) }
        : {}),
      notes: [
        ...(shown.some((r) => r.plan.unlimited)
          ? ["Unlimited plans can slow down after heavy use. The fair use policy on each plan's page gives the limit."]
          : []),
        ...(currency
          ? [
              missingCurrency
                ? `Prices are not available in ${currency}, so they are in USD only.`
                : `${currency} prices are converted from USD and can change with the exchange rate.`,
            ]
          : []),
        buying(ctx.channel),
      ],
    };
  },
};

const getTravelEsim: TravelTool = {
  name: "get_travel_esim",
  title: "Get a Roamify eSIM plan's details",
  description:
    "Get the full details of one Roamify eSIM plan by its plan_id from search_travel_esims: data, days, retail price, hotspot, " +
    "calls and texts, top-ups, and every country it covers with the local networks. Use it when someone asks more about a plan " +
    "from the search results.",
  cards: cardsToolMeta("Opening the plan", "Opened the plan"),
  inputSchema: {
    type: "object",
    properties: {
      plan_id: { type: "string", description: "The plan_id from search_travel_esims, such as esim-japan-7days-5gb-all." },
      currency: CURRENCY_INPUT,
    },
    required: ["plan_id"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const planId = text(args.plan_id);
    if (!/^[A-Za-z0-9-]{3,120}$/.test(planId)) throw new ToolInputError("plan_id must be a plan_id from search_travel_esims.");
    const currency = readCurrency(args.currency);
    const hit = await findPlan(planId, ctx);
    if (!hit) throw new ToolInputError(`No plan on sale has the id ${planId}. Use search_travel_esims to find current plans.`);
    const { destination, plan } = hit;
    return {
      ...describe(destination, plan, ctx, [], currency),
      coverage: destination.coverage.map((c) =>
        [c.name, [c.carriers.join(", "), c.networks.join("/")].filter(Boolean).join(" ")].filter(Boolean).join(": "),
      ),
      good_to_know: [
        "The eSIM arrives by email with a QR code. It works on one device only.",
        "When the days start, and whether the eSIM must be installed after arrival, depends on the plan. The plan's page states both.",
        ...(plan.unlimited ? ["Speed can drop after heavy use. The fair use policy on the plan's page gives the limit."] : []),
        "Check that the phone supports eSIM and is unlocked. check_esim_device looks up a model.",
        buying(ctx.channel),
      ],
    };
  },
};

const listEsimDestinations: TravelTool = {
  name: "list_esim_destinations",
  title: "List Roamify eSIM destinations",
  description:
    "List the countries, regions and global products Roamify sells eSIM plans for, by name. Use it when someone asks where " +
    "Roamify works, or to find the name of a region to search. Filter by part of a name or by type.",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", description: "Part of a destination's name, such as island or Asia." },
      type: { type: "string", enum: ["country", "regional", "global"], description: "Only single countries and territories, regions, or global products." },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const wanted = fold(text(args.name));
    const all = await listDestinations(ctx);
    const hits = all
      .filter((d) => (!wanted || fold(d.name).includes(wanted)) && (!args.type || d.type === args.type))
      .sort((a, b) => a.name.localeCompare(b.name));
    const namesOf = (type: Destination["type"]) => hits.filter((d) => d.type === type).map((d) => d.name);
    return {
      destinations_found: hits.length,
      countries_and_territories: namesOf("country"),
      regions: namesOf("regional"),
      global: namesOf("global"),
      ...(hits.length === 0 ? { note: "Nothing matches. Try a shorter part of the name, or search the country with search_travel_esims." } : {}),
    };
  },
};

const checkEsimDevice: TravelTool = {
  name: "check_esim_device",
  title: "Check if a device supports eSIM",
  description:
    "Look up a phone, tablet or laptop on Roamify's list of eSIM-compatible devices, from the name as someone writes it, " +
    'such as "iPhone 13 mini" or "Galaxy S23". Returns whether it is listed, the closest entries, and how to confirm on the ' +
    "device itself. Use it before recommending a plan when the device is known or in doubt.",
  inputSchema: {
    type: "object",
    properties: { device: { type: "string", minLength: 2, maxLength: 80, description: 'The device brand and model, such as "Pixel 8a".' } },
    required: ["device"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const device = text(args.device).slice(0, 80);
    if (device.length < 2) throw new ToolInputError("device is required, such as iPhone 15.");
    return checkDevice(device, ctx.userAgent);
  },
};

const getEsimSetupSteps: TravelTool = {
  name: "get_esim_setup_steps",
  title: "Get eSIM setup steps",
  description:
    "Get the steps to install a Roamify eSIM and get online, and what to try when it does not connect. Use it when someone " +
    "asks how to set up, install or activate their Roamify eSIM, when to install it, or why it has no data.",
  inputSchema: {
    type: "object",
    properties: { device_type: { type: "string", enum: ["iphone", "android"], description: "The kind of phone, when known." } },
    additionalProperties: false,
  },
  async run(args) {
    const iphone = "On iPhone, open Settings, Cellular, Add eSIM, then scan the QR code or enter the manual codes from the email.";
    const android = "On Android, follow the steps in the email from Roamify. Menu names differ between brands.";
    const install = args.device_type === "iphone" ? [iphone] : args.device_type === "android" ? [android] : [iphone, android];
    return {
      before: [
        "Read the plan's page or the email first. Some plans must be installed after arriving, or they are disabled.",
        "If the plan's days start on first use and it can be installed anywhere, install it over Wi-Fi a day or two before travelling.",
        "If the days start at installation, or when Redeem is pressed, wait until the plan is needed.",
      ],
      install: [
        "Open the email from Roamify. To scan the QR code, show it on another screen or print it. Otherwise use the manual codes in the email.",
        ...install,
      ],
      after_arriving: [
        "Choose the Roamify eSIM for mobile data.",
        "Turn on data roaming for the Roamify eSIM. It adds no Roamify charge.",
        "Turn off data roaming on the home SIM, so the home carrier does not charge for roaming.",
      ],
      no_data: [
        "Check that the Roamify eSIM is on, is chosen for mobile data and has data roaming turned on.",
        "Restart the phone.",
        "If it still has no data, contact Roamify support: support@getroamify.com or the chat on getroamify.com.",
      ],
      warning: "Do not delete the eSIM from the phone. A deleted eSIM cannot be installed again.",
      help_center: HELP_CENTER,
    };
  },
};

const checkEsimUsage: TravelTool = {
  name: "check_esim_usage",
  title: "Check data left on an eSIM",
  description:
    "Check how much data, and any calls and texts, are left on a Roamify eSIM, whether it is active, when it ends, and what to do if it " +
    "is not working. Needs the eSIM's number (ICCID), which the traveller finds in the email from Roamify, in their Roamify " +
    "dashboard, or in the phone's eSIM settings. Use it when someone asks how much data they have left or why their Roamify eSIM " +
    "has stopped working. It returns nothing about who owns the eSIM.",
  inputSchema: {
    type: "object",
    properties: { iccid: { type: "string", minLength: 18, maxLength: 30, description: "The eSIM's number (ICCID): 18 to 22 digits starting with 89. Spaces are fine." } },
    required: ["iccid"],
    additionalProperties: false,
  },
  run: async (args, ctx) => checkUsage(text(args.iccid), ctx),
};

const findEsimTopUps: TravelTool = {
  name: "find_esim_top_ups",
  title: "Find top-ups for a plan",
  description:
    "List the top-ups that fit a Roamify eSIM plan, with data, days and price in USD, or say that the plan takes none. Needs the " +
    "plan_id: when someone names the plan they have, find it with search_travel_esims first. Use it when someone wants more data on " +
    "the eSIM they already have, or asks before buying whether a plan can be topped up. It does not buy the top-up.",
  inputSchema: {
    type: "object",
    properties: { plan_id: { type: "string", description: "The plan_id from search_travel_esims, such as esim-europe-7days-1gb-all." } },
    required: ["plan_id"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const planId = text(args.plan_id);
    if (!/^[A-Za-z0-9-]{3,120}$/.test(planId)) throw new ToolInputError("plan_id must be a plan_id from search_travel_esims.");
    const hit = await findPlan(planId, ctx);
    if (!hit) throw new ToolInputError(`No plan on sale has the id ${planId}. Use search_travel_esims to find current plans.`);
    return listTopUps(hit.destination, hit.plan, ctx);
  },
};

const PUBLIC_TOOLS: TravelTool[] = [searchTravelEsims, getTravelEsim, listEsimDestinations, checkEsimDevice, getEsimSetupSteps];
const OWNED_ESIM_TOOLS: TravelTool[] = [checkEsimUsage, findEsimTopUps];

export const travelTools: TravelTool[] = [...PUBLIC_TOOLS, ...OWNED_ESIM_TOOLS];
export const toolsFor = (channel: Channel): TravelTool[] => (channel.ownedEsimTools ? travelTools : PUBLIC_TOOLS);

/** The inputs a store sees. A row of cards holds fewer plans than a list, so the limit is lower there. */
export function inputSchemaFor(tool: TravelTool, channel: Channel): TravelTool["inputSchema"] {
  const limit = tool.inputSchema.properties.limit;
  if (!channel.cards || !limit) return tool.inputSchema;
  return { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, limit: { ...limit, maximum: MAX_CARDS } } };
}
