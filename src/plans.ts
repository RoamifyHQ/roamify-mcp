/**
 * Trip-based plan search: turns "10 days in Japan and Korea, about 5 GB,
 * need hotspot" into a short ranked list of packages, instead of the full
 * catalogue that get_esim_packages returns.
 */
import { tools } from "./generated/tools";
import { callApi, ToolInputError, type CallContext } from "./roamify";
import type { ExtraTool } from "./extra-tools";
import type { ToolDefinition } from "./types";

const UNLIMITED_SENTINEL = 1e15;
const MAX_PAGES = 8;
const PAGE_SIZE = 250;

interface Signal {
  code?: string;
  name?: string;
  networks?: string[];
  carriers?: string[];
}
interface RawPackage {
  packageId: string;
  package?: string;
  plan?: string;
  activation?: string;
  day?: number;
  price?: number;
  isUnlimited?: boolean;
  isAPNAutomatic?: boolean;
  apn?: string;
  dataAmount?: number;
  dataUnit?: string;
  withHotspot?: boolean;
  withTopUp?: boolean;
  withCall?: boolean;
  withSMS?: boolean;
  withUsageCheck?: boolean;
  withThrottle?: boolean;
  withDestinationInstall?: boolean;
  withDataRoaming?: boolean;
  throttle?: { throttleSpeed?: number; throttleSpeedUnit?: string; throttleThreshold?: number; throttleThresholdUnit?: string };
  requirements?: { travelDate?: boolean };
  notes?: unknown[];
}
interface Destination {
  id?: string;
  countryName?: string;
  countryCode?: string;
  region?: string;
  geography?: string;
  signals?: Signal[];
  packages?: RawPackage[];
}

const apiTool = (name: string): ToolDefinition => {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`Missing generated tool ${name}`);
  return tool;
};
const packagesTool = () => apiTool("get_esim_packages");

const toGb = (amount: number | undefined, unit: string | undefined): number | undefined => {
  if (amount === undefined || amount === null || amount < 0) return undefined;
  const u = (unit ?? "MB").toUpperCase();
  if (u === "GB") return amount;
  if (u === "KB") return amount / 1024 / 1024;
  return amount / 1024;
};
const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

const isUnlimited = (p: RawPackage) => p.isUnlimited === true || (p.dataAmount ?? 0) >= UNLIMITED_SENTINEL;

/** Data in GB for a capped plan; undefined for unlimited plans. */
export function dataGb(p: RawPackage): number | undefined {
  return isUnlimited(p) ? undefined : toGb(p.dataAmount, p.dataUnit);
}

export function describeData(p: RawPackage): string {
  if (!isUnlimited(p)) {
    const gb = dataGb(p);
    return gb === undefined ? "unknown" : `${round(gb)} GB`;
  }
  const t = p.throttle;
  if (p.withThrottle && t?.throttleThreshold !== undefined) {
    const after = `${t.throttleThreshold} ${(t.throttleThresholdUnit ?? "GB").toUpperCase()}`;
    const speed = t.throttleSpeed ? ` to ${t.throttleSpeed} ${t.throttleSpeedUnit ?? "kbps"}` : "";
    return `Unlimited, slows${speed} after ${after}`;
  }
  return "Unlimited";
}

interface Country {
  code: string;
  name: string;
}

const fold = (v: string) => v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();

/** Turn "JP", "jp" or "Japan" into the code and name the packages API accepts. */
async function resolveCountries(inputs: string[], ctx: CallContext): Promise<Country[]> {
  const res = await callApi(apiTool("get_esim_countries"), {}, ctx);
  if (!res.ok) throw new ToolInputError(`Could not load the country list (HTTP ${res.status}).`);
  const list = ((res.body as { data?: { countries?: Country[] } }).data?.countries ?? []).filter((c) => c.code && c.name);
  const found: Country[] = [];
  const missing: string[] = [];
  for (const input of inputs) {
    const key = fold(input);
    const hit = list.find((c) => fold(c.code) === key) ?? list.find((c) => fold(c.name) === key);
    if (hit) found.push(hit);
    else missing.push(input);
  }
  if (missing.length) {
    throw new ToolInputError(
      `Not in the Roamify country list: ${missing.join(", ")}. Use a code or name from get_esim_countries.`,
    );
  }
  return found;
}

/** Every destination that sells in this country: its own plans plus regional and global ones. */
async function fetchDestinations(where: Country, ctx: CallContext, extra: Record<string, unknown>): Promise<Destination[]> {
  const out: Destination[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await callApi(packagesTool(), { country: where.name, ...extra, page, pageSize: PAGE_SIZE }, ctx);
    if (!res.ok) {
      const detail = typeof res.body === "string" ? res.body : JSON.stringify(res.body);
      throw new ToolInputError(`Roamify API returned HTTP ${res.status} for ${where.name}: ${detail.slice(0, 500)}`);
    }
    const body = res.body as { data?: { packages?: Destination[] }; pagination?: { hasNextPage?: boolean } };
    out.push(...(body.data?.packages ?? []));
    if (!body.pagination?.hasNextPage) break;
  }
  return out;
}

const matchesCountry = (s: Signal, c: Country) =>
  fold(s.code ?? "") === fold(c.code) || fold(s.name ?? "") === fold(c.name);

interface Row {
  pkg: RawPackage;
  dest: Destination;
}

function planRow(r: Row, countries: Country[]) {
  const p = r.pkg;
  const gb = dataGb(p);
  const price = p.price ?? 0;
  const coverage = (r.dest.signals ?? []).filter((s) => countries.some((c) => matchesCountry(s, c)));
  return {
    packageId: p.packageId,
    name: p.package,
    destination: r.dest.countryName ?? r.dest.region,
    geography: r.dest.geography,
    countriesCovered: r.dest.signals?.length,
    days: p.day,
    data: describeData(p),
    partnerPriceUsd: price,
    pricePerGbUsd: gb ? round(price / gb, 2) : undefined,
    pricePerDayUsd: p.day ? round(price / p.day, 2) : undefined,
    hotspot: p.withHotspot,
    calls: p.withCall,
    sms: p.withSMS,
    activation: p.activation,
    usageCheck: p.withUsageCheck,
    topUp: p.withTopUp,
    travelDateRequired: p.requirements?.travelDate === true ? true : undefined,
    networks: coverage.length
      ? Object.fromEntries(coverage.map((s) => [s.code ?? s.name, { networks: s.networks, carriers: s.carriers }]))
      : undefined,
  };
}

const SORTS = ["price", "price_per_gb", "validity", "data"] as const;
type Sort = (typeof SORTS)[number];

export const findEsimPlans: ExtraTool = {
  name: "find_esim_plans",
  title: "Find eSIM plans for a trip",
  description:
    "Find the best eSIM packages for a trip, as a short ranked list instead of the full catalogue. Give the countries " +
    "the traveller will visit and, if known, how many days, how much data and whether they need a hotspot. With more " +
    "than one country, only packages that cover every country are returned (regional and global ones). Each plan shows " +
    "your partner price in USD, price per GB and per day, data (and when an unlimited plan slows down), validity, hotspot, activation and the " +
    "networks in each requested country. Use this for questions like 'what's the cheapest eSIM for 2 weeks in Japan with " +
    "10 GB?'. Then use get_esim_plan for one package's full details before ordering.",
  scope: "roamify:read",
  needsAuth: true,
  annotations: { title: "Find eSIM plans for a trip", readOnlyHint: true, openWorldHint: true },
  inputSchema: {
    type: "object",
    properties: {
      countries: {
        type: "array",
        items: { type: "string" },
        minItems: 1,
        maxItems: 10,
        description: "Countries on the trip, as ISO codes (\"JP\") or names (\"Japan\"), 1 to 10.",
      },
      days: { type: "number", minimum: 1, description: "Length of the trip in days. Only plans valid at least this long are returned." },
      dataGb: { type: "number", minimum: 0, description: "Data the traveller needs, in GB. Unlimited plans always qualify; check their slowdown in the data field." },
      unlimitedOnly: { type: "boolean", description: "Only unlimited plans." },
      geography: {
        type: "string",
        enum: ["local", "regional", "global"],
        description: "Only single-country (local), regional or global plans.",
      },
      hotspot: { type: "boolean", description: "Only plans that allow sharing data as a hotspot." },
      maxPriceUsd: { type: "number", minimum: 0, description: "Highest partner price in USD." },
      sort: {
        type: "string",
        enum: [...SORTS],
        description: "price (default, cheapest first), price_per_gb, validity (longest first) or data (most first).",
      },
      limit: { type: "number", minimum: 1, maximum: 25, description: "How many plans to return, 1 to 25. Default 10." },
    },
    required: ["countries"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    if (!Array.isArray(args.countries) || args.countries.length === 0 || args.countries.length > 10) {
      throw new ToolInputError("countries must be a list of 1 to 10 countries");
    }
    const inputs = [...new Set(args.countries.map((c) => String(c).trim()).filter(Boolean))];
    const countries = await resolveCountries(inputs, ctx);
    const days = typeof args.days === "number" ? args.days : undefined;
    const needGb = typeof args.dataGb === "number" ? args.dataGb : undefined;
    const sort: Sort = SORTS.includes(args.sort as Sort) ? (args.sort as Sort) : "price";
    const limit = Math.min(25, Math.max(1, Math.floor(typeof args.limit === "number" ? args.limit : 10)));
    const extra: Record<string, unknown> = {};
    if (args.unlimitedOnly === true) extra.isUnlimited = true;

    // Every country's packages, then keep those offered for all of them.
    // One query is enough: asking for one country returns its own plans plus every regional and global
    // plan that covers it. A plan fits the trip when its coverage includes every other country too.
    if (typeof args.geography === "string") extra.geography = args.geography;
    const destinations = await fetchDestinations(countries[0], ctx, extra);
    const covers = (dest: Destination) =>
      countries.every((c) =>
        (dest.signals ?? []).some((s) => matchesCountry(s, c)) ||
        fold(dest.countryCode ?? "") === fold(c.code),
      );
    const covering: Row[] = [];
    for (const dest of destinations) {
      if (countries.length > 1 && !covers(dest)) continue;
      for (const pkg of dest.packages ?? []) covering.push({ pkg, dest });
    }

    const fits = covering.filter(({ pkg: p }) => {
      if (days !== undefined && (p.day ?? 0) < days) return false;
      if (args.unlimitedOnly === true && !isUnlimited(p)) return false;
      if (args.hotspot === true && p.withHotspot !== true) return false;
      if (typeof args.maxPriceUsd === "number" && (p.price ?? Infinity) > args.maxPriceUsd) return false;
      if (needGb !== undefined && !isUnlimited(p)) {
        // A capped plan with no readable data amount can't be shown to meet the need.
        const gb = dataGb(p);
        if (gb === undefined || gb < needGb) return false;
      }
      return true;
    });

    // Capped plans with a known amount first, then unlimited, then plans whose data amount is unknown.
    const kind = (r: Row) => (isUnlimited(r.pkg) ? 1 : dataGb(r.pkg) === undefined ? 2 : 0);
    const gbOf = (r: Row) => dataGb(r.pkg) ?? 0;
    const ranked = [...fits].sort((a, b) => {
      const pa = a.pkg.price ?? Infinity;
      const pb = b.pkg.price ?? Infinity;
      switch (sort) {
        case "price_per_gb":
          return kind(a) - kind(b) || pa / (gbOf(a) || 1) - pb / (gbOf(b) || 1) || pa - pb;
        case "validity":
          return (b.pkg.day ?? 0) - (a.pkg.day ?? 0) || pa - pb;
        case "data": {
          // Unlimited is the most data, unknown the least.
          const rank = (r: Row) => (kind(r) === 1 ? 0 : kind(r) === 2 ? 2 : 1);
          return rank(a) - rank(b) || gbOf(b) - gbOf(a) || pa - pb;
        }
        default:
          return pa - pb || (b.pkg.day ?? 0) - (a.pkg.day ?? 0);
      }
    });

    return {
      query: { countries: countries.map((c) => c.name), days, dataGb: needGb, unlimitedOnly: args.unlimitedOnly, hotspot: args.hotspot, maxPriceUsd: args.maxPriceUsd, sort },
      packagesFound: covering.length,
      matching: fits.length,
      shown: Math.min(limit, fits.length),
      plans: ranked.slice(0, limit).map((r) => planRow(r, countries)),
      ...(fits.length === 0
        ? {
            note:
              covering.length === 0
                ? "No package covers all of these countries. Try fewer countries, or look for a regional plan with get_esim_packages."
                : "Packages exist for these countries, but none match every filter. Loosen days, dataGb, hotspot or maxPriceUsd.",
          }
        : {}),
      prices: "partnerPriceUsd is your cost per eSIM from Roamify, not a retail price.",
    };
  },
};

export const getEsimPlan: ExtraTool = {
  name: "get_esim_plan",
  title: "Get one eSIM plan's details",
  description:
    "Everything about one eSIM package before you sell or order it: data and speed after any limit, validity and when it " +
    "starts, partner price, hotspot, calls and SMS, whether usage can be checked, APN setup, whether a travel date is " +
    "required when the profile is applied, the package notes, and every country it covers with networks and carriers.",
  scope: "roamify:read",
  needsAuth: true,
  annotations: { title: "Get one eSIM plan's details", readOnlyHint: true, openWorldHint: true },
  inputSchema: {
    type: "object",
    properties: { packageId: { type: "string", description: "The packageId, from find_esim_plans or get_esim_packages." } },
    required: ["packageId"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const packageId = typeof args.packageId === "string" ? args.packageId.trim() : "";
    if (!packageId) throw new ToolInputError("packageId is required");
    const res = await callApi(packagesTool(), { packageId }, ctx);
    if (!res.ok) {
      throw new ToolInputError(`Roamify API returned HTTP ${res.status}: ${JSON.stringify(res.body).slice(0, 500)}`);
    }
    const dests = ((res.body as { data?: { packages?: Destination[] } }).data?.packages ?? []);
    for (const dest of dests) {
      const pkg = dest.packages?.find((p) => p.packageId === packageId);
      if (!pkg) continue;
      return {
        ...planRow({ pkg, dest }, []),
        networks: undefined,
        setup: {
          apnAutomatic: pkg.isAPNAutomatic,
          apn: pkg.apn || undefined,
          dataRoamingMustBeOn: pkg.withDataRoaming,
          withDestinationInstall: pkg.withDestinationInstall,
          travelDateRequired: pkg.requirements?.travelDate === true,
        },
        throttle: pkg.withThrottle ? pkg.throttle : undefined,
        notes: pkg.notes?.length ? pkg.notes : undefined,
        coverage: (dest.signals ?? []).map((s) => ({ code: s.code, name: s.name, networks: s.networks, carriers: s.carriers })),
        package: pkg,
      };
    }
    return { found: false, message: `No package with packageId ${packageId}. Check it with find_esim_plans.` };
  },
};
