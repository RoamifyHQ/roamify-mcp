/** Roamify's public list of eSIM-ready devices, https://www.getroamify.com/compatible-devices.md */
import { ToolInputError } from "../roamify";
import { matchDevices, tokens } from "../support-tools";

export const DEVICES_PAGE = "https://www.getroamify.com/en/esim-compatible-devices/";
const DEVICES_FILE = "https://www.getroamify.com/compatible-devices.md";
const CACHE_MS = 6 * 60 * 60 * 1000;

export interface ListedDevice {
  brand: string;
  model: string;
  deviceType?: string;
}

export function parseDevices(markdown: string): ListedDevice[] {
  const devices: ListedDevice[] = [];
  let brand = "";
  for (const line of markdown.split("\n")) {
    const heading = line.match(/^## (.+)$/);
    if (heading) brand = heading[1].trim();
    // "- iPhone 13 / iPhone 13 mini (smartphone)". The text above the brands has list items too, without a type.
    const item = line.match(/^- (.+) \((smartphone|tablet|laptop|smartwatch|watch|router|[a-z ]+)(?:;[^)]*)?\)$/);
    if (brand && item) devices.push({ brand, model: item[1].trim(), deviceType: item[2] });
  }
  return devices;
}

let cached: { expires: number; devices: ListedDevice[] } | undefined;
/** For tests. */
export const clearDeviceCache = () => void (cached = undefined);

async function loadDevices(userAgent: string): Promise<ListedDevice[]> {
  if (cached && cached.expires > Date.now()) return cached.devices;
  const response = await fetch(
    new Request(DEVICES_FILE, { headers: { "user-agent": userAgent }, signal: AbortSignal.timeout(10_000) }),
  ).catch(() => undefined);
  const devices = response?.ok ? parseDevices(await response.text()) : [];
  if (devices.length === 0) {
    if (cached) return cached.devices;
    throw new ToolInputError(`The device list is unavailable right now. The traveller can check ${DEVICES_PAGE}`);
  }
  cached = { expires: Date.now() + CACHE_MS, devices };
  return devices;
}

export async function checkDevice(query: string, userAgent: string) {
  const devices = await loadDevices(userAgent);
  const { want, matches } = matchDevices(query, devices);
  const exact = matches.filter((m) => m.exact).map((m) => m.device);
  // "iPad 7th or later generation" covers models its text does not name, so the numbers can't be compared.
  const words = want.filter((t) => !/\d/.test(t) && !["generation", "gen", "inch"].includes(t));
  const ranges = devices.filter(
    (d) => /or later/i.test(d.model) && words.length > 0 && words.every((w) => tokens(d.model).includes(w)),
  );
  const show = (list: { brand?: string; model?: string }[]) => list.map((d) => d.model);
  const before = [
    "The phone must be unlocked. Phones locked to a carrier are not supported.",
    "Some versions of a listed model have no eSIM, including phones sold in mainland China and Hong Kong.",
    "To confirm, dial *#06#: if an EID number shows, the phone supports eSIM.",
  ];
  if (exact.length) return { device: query, result: "listed", listed_models: show(exact), before_buying: before, full_list: DEVICES_PAGE };
  if (ranges.length) {
    return {
      device: query,
      result: "check_generation",
      explanation: "These entries cover a range of generations. Compare them with the traveller's exact model.",
      listed_models: show(ranges),
      before_buying: before,
      full_list: DEVICES_PAGE,
    };
  }
  return {
    device: query,
    result: "not_found",
    explanation:
      "Not on Roamify's list as written. That does not prove the device lacks eSIM: check the exact model name, or dial *#06# and look for an EID number.",
    closest_models: show(matches.map((m) => m.device)),
    before_buying: before,
    full_list: DEVICES_PAGE,
  };
}
