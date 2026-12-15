/**
 * Tools for the questions partners' support teams get most: does this phone
 * work, and what can this customer top up with.
 */
import { tools } from "./generated/tools";
import { callApi, ToolInputError, type CallContext } from "./roamify";
import type { ExtraTool } from "./extra-tools";
import type { ToolDefinition } from "./types";

const apiTool = (name: string): ToolDefinition => {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`Missing generated tool ${name}`);
  return tool;
};

async function getData<T>(name: string, args: Record<string, unknown>, ctx: CallContext): Promise<T> {
  const res = await callApi(apiTool(name), args, ctx);
  if (!res.ok) {
    const detail = typeof res.body === "string" ? res.body : JSON.stringify(res.body);
    throw new ToolInputError(`Roamify API returned HTTP ${res.status}: ${detail.slice(0, 500)}`);
  }
  return (res.body as { data: T }).data;
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

// ---------- Device check ----------

interface Device {
  model?: string;
  name?: string;
  brand?: string;
  os?: string;
  deviceType?: string;
}

/** Lower-case words, with "+" read as "plus" and letters split from numbers only where the list does. */
export function tokens(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\+/g, " plus ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter(Boolean);
}

/** Words people add that the device list never has. */
const NOISE = new Set(["the", "my", "phone", "smartphone", "apple", "series", "model", "is", "does", "work", "esim"]);

/** The models one list entry names, for example "Galaxy S21 / S21+ / S21 Ultra" is three. */
function variants(device: Device): string[][] {
  const brand = new Set(tokens(device.brand ?? ""));
  return (device.model ?? device.name ?? "")
    .split("/")
    .map((v) => tokens(v).filter((t) => !brand.has(t) && !NOISE.has(t)))
    .filter((v) => v.length > 0);
}

export function matchDevices(query: string, devices: Device[], limit = 5) {
  const want = tokens(query).filter((t) => !NOISE.has(t));
  if (want.length === 0) return { want, matches: [] as { device: Device; score: number; exact: boolean }[] };
  const wanted = new Set(want);
  const scored = devices.map((device) => {
    const have = new Set(tokens(`${device.brand ?? ""} ${device.name ?? ""} ${device.model ?? ""}`));
    const hits = want.filter((t) => have.has(t)).length;
    // A number in the query (13, s21, 8a) has to match, or "iPhone 13" would match every iPhone.
    const numbersOk = want.filter((t) => /\d/.test(t)).every((t) => have.has(t));
    // Exact means one listed model is fully named by the query and the query adds nothing the entry lacks,
    // so "Huawei P40" doesn't pass because "Huawei P40 Pro" is listed, and "Samsung" alone matches nothing exactly.
    const exact =
      numbersOk && hits === want.length && variants(device).some((v) => v.every((t) => wanted.has(t)));
    return { device, score: numbersOk ? hits / want.length : 0, exact };
  });
  const matches = scored
    .filter((s) => s.score > 0)
    .sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score || (a.device.model ?? "").length - (b.device.model ?? "").length)
    .slice(0, limit);
  return { want, matches };
}

export const checkDevice: ExtraTool = {
  name: "check_device",
  title: "Check if a phone supports eSIM",
  description:
    "Check whether a phone, tablet or watch is on Roamify's list of eSIM-compatible devices, from a name as the " +
    "customer writes it, such as \"iPhone 13 mini\", \"galaxy s21+\" or \"Pixel 8a\". Returns whether it is listed " +
    "and the closest entries. Use it before selling a plan to a customer who isn't sure their phone works.",
  scope: "roamify:read",
  needsAuth: true,
  annotations: { title: "Check if a phone supports eSIM", readOnlyHint: true, openWorldHint: true },
  inputSchema: {
    type: "object",
    properties: {
      device: { type: "string", minLength: 2, description: "The device as the customer names it, for example \"Samsung Galaxy S21\"." },
    },
    required: ["device"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const query = typeof args.device === "string" ? args.device.trim() : "";
    if (query.length < 2) throw new ToolInputError("device is required");
    const devices = await getData<Device[]>("get_compatible_devices", {}, ctx);
    const { matches } = matchDevices(query, Array.isArray(devices) ? devices : []);
    const exact = matches.filter((m) => m.exact);
    const show = (m: { device: Device }) => ({
      name: m.device.name,
      models: m.device.model,
      brand: m.device.brand,
      os: m.device.os,
      type: m.device.deviceType,
    });
    return {
      device: query,
      listed: exact.length > 0,
      verdict:
        exact.length > 0
          ? "On the compatible list."
          : matches.length > 0
            ? "Not found as written. The closest entries are below; check the exact model with the customer."
            : "Not on the compatible list. Check the exact model name with the customer.",
      matches: (exact.length ? exact : matches).map(show),
      alsoCheck:
        "The phone must be unlocked for other carriers. Some regional versions of a listed model have no eSIM, " +
        "so the customer can confirm in their phone settings that an eSIM or digital SIM can be added.",
    };
  },
};

// ---------- Top-up finder ----------

interface Usage {
  iccid?: string;
  status?: string;
  startedAt?: number;
  expiredAt?: number;
  allowedData?: number;
  remainingData?: number;
}
interface TopUp {
  packageId: string;
  package?: string;
  day?: number;
  price?: number;
  activation?: string;
  withHotspot?: boolean;
  data?: { isUnlimited?: boolean; dataAmount?: number; dataUnit?: string };
  notes?: unknown[];
}

const UNLIMITED_SENTINEL = 1e15;
const isUnlimitedTopUp = (t: TopUp): boolean =>
  t.data?.isUnlimited === true || (t.data?.dataAmount ?? 0) >= UNLIMITED_SENTINEL;
const topUpGb = (t: TopUp): number | undefined => {
  if (isUnlimitedTopUp(t)) return undefined;
  const amount = t.data?.dataAmount;
  if (amount === undefined || amount < 0) return undefined;
  const unit = (t.data?.dataUnit ?? "MB").toUpperCase();
  return unit === "GB" ? amount : unit === "KB" ? amount / 1024 / 1024 : amount / 1024;
};
const isoTime = (s?: number) => (s && s > 0 ? new Date(s * 1000).toISOString() : undefined);

export function summarizeUsage(u: Usage, now = Date.now()) {
  const allowed = u.allowedData ?? 0;
  const remaining = u.remainingData ?? 0;
  const expires = u.expiredAt && u.expiredAt > 0 ? u.expiredAt * 1000 : undefined;
  return {
    status: u.status,
    dataUsedPercent: allowed > 0 ? round(((allowed - remaining) / allowed) * 100, 0) : undefined,
    remainingData: u.remainingData,
    allowedData: u.allowedData,
    startedAt: isoTime(u.startedAt),
    expiresAt: isoTime(u.expiredAt),
    daysLeft: expires ? Math.max(0, round((expires - now) / 86_400_000, 1)) : undefined,
  };
}

export const findTopUps: ExtraTool = {
  name: "find_top_ups",
  title: "Find top-ups for an eSIM",
  description:
    "For a customer who is running out of data or days: shows the eSIM's current usage and the top-ups it can " +
    "take, cheapest first, filtered to what they need. Prices are your partner cost in USD. To buy one, use " +
    "create_top_up_order with the eSIM's ICCID and the chosen packageId.",
  scope: "roamify:read",
  needsAuth: true,
  annotations: { title: "Find top-ups for an eSIM", readOnlyHint: true, openWorldHint: true },
  inputSchema: {
    type: "object",
    properties: {
      iccid: { type: "string", description: "The eSIM's ICCID." },
      days: { type: "number", minimum: 1, description: "Only top-ups valid at least this many days." },
      dataGb: { type: "number", minimum: 0, description: "Only top-ups with at least this much data, in GB. Unlimited ones always qualify." },
      unlimitedOnly: { type: "boolean", description: "Only unlimited top-ups." },
      maxPriceUsd: { type: "number", minimum: 0, description: "Highest partner price in USD." },
      limit: { type: "number", minimum: 1, maximum: 25, description: "How many top-ups to return, 1 to 25. Default 10." },
    },
    required: ["iccid"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const iccid = typeof args.iccid === "string" ? args.iccid.trim() : "";
    if (!iccid) throw new ToolInputError("iccid is required");
    const limit = Math.min(25, Math.max(1, Math.floor(typeof args.limit === "number" ? args.limit : 10)));
    const topUpArgs: Record<string, unknown> = { iccid };
    if (args.unlimitedOnly === true) topUpArgs.isUnlimited = true;

    const [usage, topUps] = await Promise.all([
      getData<Usage | null>("get_esim_usage", { iccid }, ctx)
        .then((u) => (u && typeof u === "object" ? summarizeUsage(u) : { unavailable: "No usage data for this eSIM." }))
        .catch((e: Error) => ({ unavailable: e.message })),
      getData<TopUp[]>("get_compatible_top_up_packages", topUpArgs, ctx),
    ]);

    const list = Array.isArray(topUps) ? topUps : [];
    const fits = list.filter((t) => {
      if (typeof args.days === "number" && (t.day ?? 0) < args.days) return false;
      if (typeof args.maxPriceUsd === "number" && (t.price ?? Infinity) > args.maxPriceUsd) return false;
      if (typeof args.dataGb === "number" && !isUnlimitedTopUp(t)) {
        const gb = topUpGb(t);
        if (gb === undefined || gb < args.dataGb) return false;
      }
      return true;
    });
    fits.sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity) || (b.day ?? 0) - (a.day ?? 0));

    return {
      iccid,
      usage,
      topUpsAvailable: list.length,
      matching: fits.length,
      topUps: fits.slice(0, limit).map((t) => {
        const gb = topUpGb(t);
        return {
          packageId: t.packageId,
          name: t.package,
          days: t.day,
          data: gb === undefined ? (isUnlimitedTopUp(t) ? "Unlimited" : "unknown") : `${round(gb)} GB`,
          partnerPriceUsd: t.price,
          pricePerGbUsd: gb && t.price !== undefined ? round(t.price / gb) : undefined,
          activation: t.activation,
          hotspot: t.withHotspot,
          notes: t.notes?.length ? t.notes : undefined,
        };
      }),
      ...(list.length === 0
        ? { note: "This eSIM has no compatible top-ups. It may not support top-up; a new eSIM is the alternative." }
        : fits.length === 0
          ? { note: "Top-ups exist for this eSIM, but none match every filter. Loosen days, dataGb or maxPriceUsd." }
          : {}),
    };
  },
};

// ---------- Balance check for order previews ----------

interface Balance {
  balance?: number;
  currency?: string;
}

async function priceOf(packageId: string, ctx: CallContext, iccid?: string): Promise<number | undefined> {
  if (iccid) {
    const list = await getData<TopUp[]>("get_compatible_top_up_packages", { iccid, packageId }, ctx);
    return (Array.isArray(list) ? list : []).find((t) => t.packageId === packageId)?.price;
  }
  const data = await getData<{ packages?: { packages?: { packageId: string; price?: number }[] }[] }>(
    "get_esim_packages",
    { packageId },
    ctx,
  );
  for (const dest of data?.packages ?? []) {
    const hit = dest.packages?.find((p) => p.packageId === packageId);
    if (hit) return hit.price;
  }
  return undefined;
}

/**
 * For an order preview: the partner balance and, for eSIM and top-up orders, the estimated total.
 * Never throws; a lookup that fails is reported as unknown.
 */
export async function orderFunds(toolName: string, args: Record<string, unknown>, ctx: CallContext) {
  const balance = await getData<Balance>("get_balance", {}, ctx).catch(() => undefined);
  let total: number | undefined;
  let unpriced: string[] = [];
  let badQuantity: string[] = [];
  try {
    if (toolName === "create_top_up_order" && typeof args.packageId === "string" && typeof args.iccid === "string") {
      total = await priceOf(args.packageId, ctx, args.iccid);
      if (total === undefined) unpriced = [args.packageId];
    } else if ((toolName === "create_esim_order" || toolName === "create_instant_esim_order") && Array.isArray(args.items)) {
      const items = (args.items as { packageId?: unknown; quantity?: unknown }[]).filter(
        (i) => typeof i?.packageId === "string",
      );
      badQuantity = items
        .filter((i) => !(typeof i.quantity === "number" && Number.isInteger(i.quantity) && i.quantity > 0))
        .map((i) => i.packageId as string);
      const prices = await Promise.all(items.map((i) => priceOf(i.packageId as string, ctx)));
      unpriced = items.filter((_, n) => prices[n] === undefined).map((i) => i.packageId as string);
      if (unpriced.length === 0 && badQuantity.length === 0) {
        total = round(items.reduce((sum, i, n) => sum + (prices[n] ?? 0) * (i.quantity as number), 0));
      }
    }
  } catch {
    total = undefined;
  }
  const lines: string[] = [];
  if (balance?.balance !== undefined) lines.push(`Current balance: ${balance.balance} ${balance.currency ?? "USD"}.`);
  else lines.push("The balance could not be read.");
  if (total !== undefined) {
    lines.push(`Estimated total: ${total} USD at current partner prices.`);
    const currency = (balance?.currency ?? "USD").toUpperCase();
    if (balance?.balance !== undefined && currency !== "USD") {
      lines.push(`The balance is in ${currency}, so it can't be compared with the USD total here.`);
    } else if (balance?.balance !== undefined) {
      lines.push(
        balance.balance >= total
          ? "The balance covers this order."
          : `The balance is ${round(total - balance.balance)} USD short, so the order would likely fail. Top up the balance first.`,
      );
    }
  } else if (badQuantity.length) {
    lines.push(`The quantity for ${badQuantity.join(", ")} is not a whole number of 1 or more. Fix it before ordering.`);
  } else if (unpriced.length) {
    lines.push(`No current price found for ${unpriced.join(", ")}. Check the packageId before ordering.`);
  }
  return lines.join(" ");
}
