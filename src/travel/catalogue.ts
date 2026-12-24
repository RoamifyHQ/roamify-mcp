/**
 * Roamify's public retail catalogue: GET /api/esim/generic/packages. It needs no API key and returns the
 * prices travellers pay on getroamify.com, never partner prices.
 */
import { ToolInputError } from "../roamify";

const CACHE_MS = 10 * 60 * 1000;
const CACHE_ENTRIES = 40;
const TIMEOUT_MS = 12_000;
export const SITE = "https://www.getroamify.com";

export interface Coverage {
  code: string;
  name: string;
  networks: string[];
  carriers: string[];
}
export interface Plan {
  id: string;
  days: number;
  /** Megabytes; undefined when unlimited or unknown. */
  dataMb?: number;
  dataLabel: string;
  unlimited: boolean;
  priceUsd: number;
  prices: Record<string, number>;
  hotspot: boolean;
  topUp: boolean;
  idCheck: boolean;
  calls?: string;
  sms?: string;
}
export type DestinationType = "country" | "regional" | "global";
export interface Destination {
  /** The product's id, which the website's top-up list asks for. */
  id: string;
  name: string;
  code: string;
  slug: string;
  type: DestinationType;
  coverage: Coverage[];
  plans: Plan[];
}

export interface CatalogueOptions {
  baseUrl: string;
  userAgent: string;
  now?: () => number;
}

interface RawPackage {
  id?: string;
  price?: number;
  validity?: number;
  dataAmount?: number;
  dataUnit?: string;
  data?: string;
  isUnlimited?: boolean;
  isActivated?: boolean;
  withKyc?: boolean;
  withTopUp?: boolean;
  withHotspot?: boolean;
  withCall?: boolean;
  withSMS?: boolean;
  callLabel?: string;
  smsLabel?: string;
  prices?: Record<string, number>;
  signals?: { code?: string; name?: string; networks?: string[]; carriers?: string[] }[];
}
interface RawDestination {
  id?: string;
  countryName?: string;
  countryCode?: string;
  countrySlug?: string;
  region?: string;
  packages?: RawPackage[];
}

const UNIT_MB: Record<string, number> = { KB: 1 / 1024, MB: 1, GB: 1024, TB: 1024 * 1024 };
const SAFE_SEGMENT = /^[A-Za-z0-9-]+$/;

function toPlan(raw: RawPackage): Plan | undefined {
  const priceUsd = Number(raw.price);
  const days = Number(raw.validity);
  if (!raw.id || !SAFE_SEGMENT.test(raw.id) || raw.isActivated === false) return undefined;
  if (!(priceUsd > 0) || !Number.isFinite(priceUsd) || !(days > 0)) return undefined;
  const unlimited = raw.isUnlimited === true;
  const mb = Number(raw.dataAmount) * (UNIT_MB[(raw.dataUnit ?? "MB").toUpperCase()] ?? NaN);
  const dataMb = !unlimited && mb > 0 && Number.isFinite(mb) ? mb : undefined;
  return {
    id: raw.id,
    days,
    dataMb,
    dataLabel: unlimited ? "Unlimited" : raw.data?.trim() || (dataMb ? `${Math.round((dataMb / 1024) * 100) / 100} GB` : "See plan"),
    unlimited,
    priceUsd,
    prices: raw.prices ?? {},
    hotspot: raw.withHotspot === true,
    topUp: raw.withTopUp === true,
    idCheck: raw.withKyc === true,
    calls: raw.withCall ? raw.callLabel || "Included" : undefined,
    sms: raw.withSMS ? raw.smsLabel || "Included" : undefined,
  };
}

function toDestination(raw: RawDestination): Destination | undefined {
  if (!raw.countryName || !raw.countryCode || !raw.countrySlug || !SAFE_SEGMENT.test(raw.countrySlug)) return undefined;
  const packages = raw.packages ?? [];
  const seen = new Set<string>();
  const plans: Plan[] = [];
  for (const pkg of packages) {
    const plan = toPlan(pkg);
    if (!plan || seen.has(plan.id)) continue;
    seen.add(plan.id);
    plans.push(plan);
  }
  return {
    id: raw.id ?? "",
    name: raw.countryName,
    code: raw.countryCode,
    slug: raw.countrySlug.toLowerCase(),
    type: raw.region === "regional" ? "regional" : raw.region === "global" ? "global" : "country",
    // The API repeats a destination's coverage on each of its packages.
    coverage: (packages[0]?.signals ?? [])
      .filter((s) => s.name)
      .map((s) => ({ code: s.code ?? "", name: s.name!, networks: s.networks ?? [], carriers: s.carriers ?? [] })),
    plans,
  };
}

const cache = new Map<string, { expires: number; value: Promise<Destination[]> }>();
/** For tests. */
export const clearCatalogueCache = () => cache.clear();

async function load(params: Record<string, string>, options: CatalogueOptions): Promise<Destination[]> {
  const url = new URL("/api/esim/generic/packages", options.baseUrl);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  let response: Response;
  try {
    response = await fetch(
      new Request(url, {
        headers: { accept: "application/json", "user-agent": options.userAgent },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }),
    );
  } catch {
    throw new ToolInputError("Roamify's plan catalogue did not answer. Try again in a moment.");
  }
  if (!response.ok) {
    throw new ToolInputError(`Roamify's plan catalogue is unavailable right now (HTTP ${response.status}). Try again in a moment.`);
  }
  const body = (await response.json().catch(() => undefined)) as { data?: { packages?: RawDestination[] } } | undefined;
  if (!Array.isArray(body?.data?.packages)) {
    throw new ToolInputError("Roamify's plan catalogue sent an unreadable answer. Try again in a moment.");
  }
  return body.data.packages.map(toDestination).filter((d): d is Destination => d !== undefined);
}

function read(params: Record<string, string>, options: CatalogueOptions): Promise<Destination[]> {
  const now = (options.now ?? Date.now)();
  const key = `${options.baseUrl}?${new URLSearchParams(params)}`;
  const hit = cache.get(key);
  if (hit && hit.expires > now) return hit.value;
  cache.delete(key);
  const value = load(params, options);
  cache.set(key, { expires: now + CACHE_MS, value });
  // A failed read is not kept, so the next call tries again.
  value.catch(() => {
    if (cache.get(key)?.value === value) cache.delete(key);
  });
  while (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
  return value;
}

/** Every destination on sale, without its plans. An id that matches nothing keeps the answer small. */
export const listDestinations = (options: CatalogueOptions) => read({ packageId: "none" }, options);
/** Every product that works in a country: its own plans plus regional and global ones. */
export const plansCovering = (code: string, options: CatalogueOptions) => read({ code }, options);
/** One product, such as Europe, by the catalogue's own code. */
export const plansOf = (destinationCode: string, options: CatalogueOptions) =>
  read({ countryCode: destinationCode }, options);

/**
 * Looks a plan up by id, together with its destination's code. With the id alone the API works the country
 * out from the id, and misses every destination with more than one word, such as united-states.
 */
export async function findPlan(planId: string, options: CatalogueOptions) {
  const id = planId.toLowerCase();
  const [home] = (await listDestinations(options))
    .filter((d) => id.startsWith(`esim-${d.slug}-`))
    .sort((a, b) => b.slug.length - a.slug.length);
  const params = { packageId: planId, ...(home ? { countryCode: home.code } : {}) };
  for (const destination of await read(params, options)) {
    const plan = destination.plans.find((p) => p.id === planId);
    if (plan) return { destination, plan };
  }
  return undefined;
}

export function planUrl(slug: string, planId: string, source: string): string {
  const url = new URL(`/en/esim/${slug}/${planId.toLowerCase()}/`, SITE);
  url.searchParams.set("utm_source", source);
  url.searchParams.set("utm_medium", "ai_app");
  return url.href;
}

// ---------- Place names ----------

export const fold = (v: string) =>
  v
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/^ ?the /, "")
    .trim();

/** Names people use that differ from the standard English country name. */
const ALIASES: Record<string, string> = {
  uk: "GB", "great britain": "GB", britain: "GB", england: "GB", wales: "GB", "northern ireland": "GB",
  usa: "US", "u s a": "US", "u s": "US", america: "US", "united states of america": "US",
  uae: "AE", emirates: "AE", korea: "KR", "republic of korea": "KR", turkey: "TR", turkiye: "TR",
  "czech republic": "CZ", holland: "NL", "hong kong": "HK", macau: "MO", macao: "MO", burma: "MM", myanmar: "MM",
  "ivory coast": "CI", "cape verde": "CV", vatican: "VA", swaziland: "SZ", macedonia: "MK", palestine: "PS",
  "bosnia and herzegovina": "BA", bosnia: "BA", "democratic republic of the congo": "CD", drc: "CD",
  "republic of the congo": "CG", congo: "CG", "saint lucia": "LC", "saint martin": "MF", "east timor": "TL",
  "russian federation": "RU", "mainland china": "CN", "viet nam": "VN",
};

let isoNames: Map<string, { code: string; name: string }> | undefined;
/** Standard English country names and codes, from the runtime's own list. */
function countryIndex() {
  if (isoNames) return isoNames;
  isoNames = new Map();
  const display = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
  const notCountries = new Set(["EU", "EZ", "UN", "XA", "XB", "QO", "ZZ"]);
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  for (const a of A)
    for (const b of A) {
      const code = a + b;
      if (notCountries.has(code)) continue;
      const name = display.of(code);
      // Retired codes such as DD map to today's country; keep only the current code.
      if (!name || new Intl.Locale(`und-${code}`).region !== code) continue;
      const entry = { code, name };
      isoNames.set(code.toLowerCase(), entry);
      isoNames.set(fold(name), entry);
    }
  for (const [alias, code] of Object.entries(ALIASES)) {
    const entry = isoNames.get(code.toLowerCase());
    if (entry) isoNames.set(alias, entry);
  }
  return isoNames;
}

export type Place =
  | { kind: "country"; code: string; name: string }
  | { kind: "product"; name: string; destinations: Destination[] };

/** Turns "JP", "Japan", "UK" or "Europe" into something the catalogue can be asked about. */
export async function resolvePlace(input: string, options: CatalogueOptions): Promise<Place> {
  const key = fold(input);
  const country = countryIndex().get(key);
  if (country) return { kind: "country", ...country };
  const all = await listDestinations(options);
  const named = all.filter((d) => fold(d.name) === key || d.code.toLowerCase() === input.trim().toLowerCase());
  // "Europe" also means "Europe Lite" and "Europe Sprint".
  const family = named.some((d) => d.type !== "country")
    ? all.filter((d) => d.type !== "country" && `${fold(d.name)} `.startsWith(`${key} `))
    : [];
  const destinations = [...new Set([...named, ...family])];
  if (destinations.length === 0) {
    throw new ToolInputError(
      `"${input}" is not a country or region Roamify lists. Use a country name, a two-letter country code, or a region from list_esim_destinations.`,
    );
  }
  return { kind: "product", name: named[0].name, destinations };
}
