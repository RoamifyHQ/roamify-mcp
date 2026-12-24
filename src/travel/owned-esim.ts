/**
 * Help with an eSIM someone already has: the data left on it, and top-ups for its plan. Both read what
 * getroamify.com shows without a sign-in: its usage page (/esim/usage/<iccid>/) and its top-up list.
 *
 * Usage takes the eSIM's own number (ICCID). The answer holds figures only, never an owner, an order or an
 * activation code, and the number itself is neither repeated in full nor logged.
 */
import { ToolInputError } from "../roamify";
import { SITE, type Destination, type Plan } from "./catalogue";
import type { TravelContext } from "./tools";

const TIMEOUT_MS = 20_000;
const SUPPORT = "support@getroamify.com or the chat on getroamify.com";
const KEEP = "Do not delete the eSIM from the phone. A deleted eSIM cannot be installed again.";

/** Reads a public answer of the website. Undefined when it has none: it gives the same error for "not found" and "failed". */
async function readSite(path: string, query: Record<string, string>, ctx: TravelContext): Promise<unknown> {
  const url = new URL(`/api/${path}/`, SITE);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  try {
    const response = await fetch(
      new Request(url, { headers: { accept: "application/json", "user-agent": ctx.userAgent }, signal: AbortSignal.timeout(TIMEOUT_MS) }),
    );
    return response.ok ? await response.json() : undefined;
  } catch {
    return undefined;
  }
}

/** Data arrives in MB, 1,024 to the GB, as the plans are sold. */
const dataAmount = (mb: number) => (mb >= 1024 ? `${Math.round((mb / 1024) * 10) / 10} GB` : `${Math.round(mb)} MB`);
const isUnlimited = (amount: number) => amount >= Number.MAX_SAFE_INTEGER;
const moment = (seconds: unknown) =>
  typeof seconds === "number" && seconds > 0 ? `${new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC` : undefined;

function left(total: unknown, remaining: unknown, unit: string): string | undefined {
  if (typeof total !== "number" || total <= 0) return undefined;
  if (isUnlimited(total)) return `Unlimited ${unit}`;
  return `${Math.min(Math.max(Number(remaining) || 0, 0), total)} of ${total} ${unit}`;
}

interface Usage {
  end?: number;
  status?: string;
  allowedData?: number;
  remainingData?: number;
  allowedSms?: number;
  remainingSms?: number;
  allowedVoice?: number;
  remainingVoice?: number;
}

type State = "active" | "installed" | "not installed" | "inactive" | "deleted" | "ended" | "not known";
/** The website's eSIM statuses. Anything else, such as UNKNOWN, is "not known": the figures still stand, the state does not. */
const STATES: Record<string, State> = {
  ACTIVATED: "active",
  INSTALLED: "installed",
  DOWNLOADED: "installed",
  NEW: "not installed",
  READY: "not installed",
  EMPTY: "not installed",
  INACTIVE: "inactive",
  DELETED: "deleted",
  REVOKED: "ended",
  EXPIRED: "ended",
};

function nextSteps(state: State, empty: boolean): string[] {
  if (state === "ended") return ["This eSIM has ended. search_travel_esims finds a new plan."];
  if (state === "deleted") return [`This eSIM was deleted from the phone and cannot be installed again. Contact Roamify support: ${SUPPORT}.`];
  if (state === "not installed") return ["This eSIM is not installed on a phone yet. get_esim_setup_steps has the steps."];
  if (empty) return ["This eSIM has used all its data. find_esim_top_ups lists top-ups for its plan, or search_travel_esims finds a new plan."];
  return [
    "If it does not connect: check that the plan covers the country the phone is in, that the Roamify eSIM is on and chosen for mobile data, and that data roaming is on for it. Then restart the phone.",
    `If it still does not connect, contact Roamify support: ${SUPPORT}.`,
  ];
}

export async function checkUsage(input: string, ctx: TravelContext) {
  const iccid = input.replace(/[\s-]/g, "").toUpperCase();
  // Some carriers end the number with a letter.
  if (!/^89\d{15,19}[0-9A-Z]$/.test(iccid)) {
    throw new ToolInputError(
      "That is not an eSIM number. It has 18 to 22 digits and starts with 89. It is in the email from Roamify, in the Roamify dashboard, and in the phone's eSIM settings, where it is called ICCID.",
    );
  }
  const usage = (await readSite("bundles/usage", { iccid }, ctx)) as (Usage & { code?: unknown }) | null | undefined;
  if (!usage || typeof usage !== "object") {
    throw new ToolInputError(
      `Roamify has no answer for that eSIM number. Check every digit and that the eSIM is from Roamify, then try again in a moment. If it still fails, contact Roamify support: ${SUPPORT}.`,
    );
  }
  const esim = `Ending in ${iccid.slice(-4)}`;
  if (typeof usage.allowedData !== "number") {
    return { esim, data_left: "Not known yet", next_steps: [`Roamify has no usage for this eSIM yet. It may still be being prepared or not in use. Try again later, or contact Roamify support: ${SUPPORT}.`] };
  }
  const over = typeof usage.end === "number" && usage.end > 0 && usage.end * 1000 < Date.now();
  const state: State = over ? "ended" : (STATES[usage.status ?? ""] ?? "not known");
  const total = usage.allowedData;
  const remaining = Math.min(Math.max(usage.remainingData ?? 0, 0), Math.max(total, 0));
  const empty = total > 0 && !isUnlimited(total) && remaining === 0;
  const usable = state !== "ended" && state !== "deleted";
  return {
    esim,
    state,
    data_left: !usable ? undefined : total <= 0 ? "Not known yet" : isUnlimited(total) ? "Unlimited" : dataAmount(remaining),
    data_in_plan: usable && total > 0 && !isUnlimited(total) ? dataAmount(total) : undefined,
    calls_left: usable ? left(usage.allowedVoice, usage.remainingVoice, "minutes") : undefined,
    texts_left: usable ? left(usage.allowedSms, usage.remainingSms, "texts") : undefined,
    ends: moment(usage.end),
    next_steps: nextSteps(state, empty),
    notes: usable
      ? ["Usage can take a while to update. The phone's own data counter for the Roamify eSIM can be more recent.", ...(state === "not installed" ? [] : [KEEP])]
      : undefined,
  };
}

interface TopUp {
  day?: number;
  price?: number;
  isActivated?: boolean;
  isUnlimited?: boolean;
  dataAmount?: number;
  withCall?: boolean;
  callLabel?: string;
  withSMS?: boolean;
  smsLabel?: string;
}

export async function listTopUps(destination: Destination, plan: Plan, ctx: TravelContext) {
  const about = { plan_id: plan.id, plan: `${destination.name} eSIM, ${plan.dataLabel}${plan.unlimited ? " data" : ""}, ${plan.days} ${plan.days === 1 ? "day" : "days"}` };
  const none = { ...about, can_top_up: false, top_ups: [], notes: ["This plan does not take top-ups. For more data, search_travel_esims finds a new plan."] };
  if (!plan.topUp) return none;
  const product = (await readSite("products/esims/topups", { productId: destination.id, optionId: plan.id }, ctx)) as { options?: unknown } | undefined;
  if (!Array.isArray(product?.options)) throw new ToolInputError("Roamify's top-up list did not answer. Try again in a moment.");
  const options = (product.options as TopUp[]).filter((o) => o.isActivated !== false && Number(o.price) > 0 && Number(o.day) > 0);
  if (options.length === 0) return none;
  return {
    ...about,
    can_top_up: true,
    top_ups: options
      .sort((a, b) => Number(a.price) - Number(b.price))
      .map((o) => ({
        data: o.isUnlimited ? "Unlimited" : Number(o.dataAmount) > 0 ? dataAmount(Number(o.dataAmount)) : undefined,
        days: o.day,
        price_usd: o.price,
        calls: o.withCall ? o.callLabel || "Included" : undefined,
        texts: o.withSMS ? o.smsLabel || "Included" : undefined,
      })),
    notes: [
      "Top-ups open once the eSIM is installed and active, and close 2 hours before it ends.",
      ctx.channel.purchaseLinks
        ? "To top up, the traveller signs in on getroamify.com, opens the eSIM in their dashboard and pays there. This app cannot place orders or take payment."
        : "This app gives top-up information only. It does not sell top-ups, place orders or take payment.",
    ],
    manage: ctx.channel.purchaseLinks ? `${SITE}/en/dashboard/esims/?utm_source=${encodeURIComponent(ctx.channel.id)}&utm_medium=ai_app` : undefined,
  };
}
