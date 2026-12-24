/**
 * The traveller app is one server with one address per app store, so each store's rules and traffic stay
 * separate. The paths are versioned because the stores keep a snapshot of the tools. Adding
 * a tool is fine; a change that would break the snapshot needs a new version.
 */
export const TRAVEL_PATH = "/travel/v1";

export interface Channel {
  /** Used as utm_source on links to getroamify.com. */
  id: string;
  /**
   * Whether results link to the plan's page on getroamify.com. The page describes the plan and is where the
   * traveller can buy it. No store gets a link to the cart or checkout.
   */
  purchaseLinks: boolean;
  /**
   * Whether plans also come back as cards (cards.ts). On for ChatGPT only: the other stores reviewed a
   * snapshot of the tools without them.
   */
  cards: boolean;
  /**
   * Whether the address has the tools for an eSIM someone already owns: data left and top-ups. Off for Claude
   * while its listing is in review, because the listing names the five tools it was submitted with. Turn it on
   * together with an edit to the listing (marketplace/README.md).
   */
  ownedEsimTools: boolean;
}

const CHANNELS: Record<string, Channel> = {
  "": { id: "mcp", purchaseLinks: true, cards: false, ownedEsimTools: true },
  claude: { id: "claude", purchaseLinks: true, cards: false, ownedEsimTools: false },
  gemini: { id: "gemini", purchaseLinks: true, cards: false, ownedEsimTools: true },
  muse: { id: "muse", purchaseLinks: true, cards: false, ownedEsimTools: true },
  chatgpt: { id: "chatgpt", purchaseLinks: true, cards: true, ownedEsimTools: true },
};

export const CHANNEL_PATHS = Object.fromEntries(
  Object.entries(CHANNELS).map(([name, channel]) => [channel.id, name ? `${TRAVEL_PATH}/${name}` : TRAVEL_PATH]),
);

/** The channel a path belongs to, or undefined when it is not a traveller app address. */
export function channelFor(pathname: string): Channel | undefined {
  const path = pathname.replace(/\/+$/, "");
  if (path !== TRAVEL_PATH && !path.startsWith(`${TRAVEL_PATH}/`)) return undefined;
  const name = path.slice(TRAVEL_PATH.length + 1);
  return Object.hasOwn(CHANNELS, name) ? CHANNELS[name] : undefined;
}
