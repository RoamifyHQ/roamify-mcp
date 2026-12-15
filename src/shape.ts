/**
 * Compact views of large API results. The raw package catalogue repeats many
 * fields that are empty or default, and lists every network in every country a
 * regional plan covers, so a page of it can run past what a client shows.
 */
import { describeData } from "./plans";

/** Default page size for get_esim_packages when the caller sets none (the API's own default is 50). */
export const PACKAGES_DEFAULT_PAGE_SIZE = 10;
/** Default page size when days, gbs or isUnlimited is set, since most destinations then come back empty. */
export const PACKAGES_FILTERED_PAGE_SIZE = 50;

export const VIEW_PROPERTY = {
  type: "string",
  enum: ["compact", "full"],
  description:
    "compact (default) returns one short line of facts per package and, for regional and global plans, only the " +
    "country codes they cover. full returns the API response unchanged, which is much larger. Use get_esim_plan for " +
    "one package's full details and networks.",
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

function compactPackage(p: Obj): Obj {
  const out: Obj = {
    packageId: p.packageId,
    name: p.package,
    days: p.day,
    priceUsd: p.price,
    data: describeData(p as never),
    activation: p.activation,
  };
  const has = (["withHotspot", "withCall", "withSMS", "withTopUp", "withUsageCheck"] as const)
    .filter((k) => p[k] === true)
    .map((k) => ({ withHotspot: "hotspot", withCall: "calls", withSMS: "sms", withTopUp: "topUp", withUsageCheck: "usageCheck" })[k]);
  if (has.length) out.includes = has;
  if (isObj(p.requirements) && p.requirements.travelDate === true) out.travelDateRequired = true;
  if (Array.isArray(p.notes) && p.notes.length) out.notes = p.notes;
  return out;
}

function compactDestination(d: Obj): Obj {
  const signals = Array.isArray(d.signals) ? (d.signals as Obj[]) : [];
  const packages = Array.isArray(d.packages) ? (d.packages as Obj[]) : [];
  // The range of the packages returned, which filters may have narrowed, not the destination's whole range.
  const prices = packages.map((p) => p.price).filter((v): v is number => typeof v === "number");
  const min = prices.length ? Math.min(...prices) : undefined;
  const max = prices.length ? Math.max(...prices) : undefined;
  const out: Obj = {
    destination: d.countryName,
    code: d.countryCode,
    geography: d.geography,
    region: d.region,
    priceRangeUsd: min === max ? min : [min, max],
  };
  if (d.geography === "local") {
    out.networks = signals.map((s) => ({ networks: s.networks, carriers: s.carriers }))[0];
  } else {
    out.covers = signals.map((s) => s.code);
  }
  out.packages = Array.isArray(d.packages) ? packages.map(compactPackage) : d.packages;
  return out;
}

/** Shape a get_esim_packages response. Unknown shapes pass through unchanged. */
export function compactPackagesResponse(body: unknown): unknown {
  if (!isObj(body) || !isObj(body.data) || !Array.isArray(body.data.packages)) return body;
  const pagination = isObj(body.pagination) ? body.pagination : undefined;
  // The days, gbs, isUnlimited and packageId filters leave destinations with no matching package in the
  // page, with an empty list. They say nothing, so leave them out and count them.
  const all = body.data.packages as Obj[];
  const withPackages = all.filter((d) => !Array.isArray(d.packages) || d.packages.length > 0);
  return {
    view: "compact: prices are your partner cost in USD. Call again with view: full for every field.",
    destinations: withPackages.map(compactDestination),
    ...(all.length > withPackages.length ? { destinationsWithNoMatch: all.length - withPackages.length } : {}),
    pagination,
    ...(pagination?.hasNextPage === true && typeof pagination.page === "number"
      ? { next: `More results: call again with page: ${pagination.page + 1}.` }
      : {}),
  };
}
