/**
 * The Roamify Partner plugin's own hostname for ChatGPT. It is the same server: OpenAI checks one plugin per
 * hostname, and mcp.roamify.io holds the check for the Roamify plugin.
 */
export const PARTNER_PLUGIN_HOST = "partner-mcp.roamify.io";

/**
 * Left out on that hostname. OpenAI doesn't let plugins collect government identifiers, and issuing a policy
 * takes the traveller's ID or passport number. Ordering goes too, because an order only reserves a policy that
 * then has to be issued. https://developers.openai.com/plugins/plugin-guidelines
 */
const PLUGIN_OMITTED_TOOLS: ReadonlySet<string> = new Set(["create_insurance_order", "apply_insurance"]);
const NOTHING: ReadonlySet<string> = new Set();

export function omittedTools(hostname: string): ReadonlySet<string> {
  return hostname === PARTNER_PLUGIN_HOST ? PLUGIN_OMITTED_TOOLS : NOTHING;
}
