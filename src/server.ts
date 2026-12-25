import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { tools as apiTools } from "./generated/tools";
import { extraTools, type ExtraTool } from "./extra-tools";
import { callApi, ToolInputError, type CallContext } from "./roamify";
import type { Environment } from "./environments";
import type { Scope, ToolDefinition } from "./types";
import { VERSION } from "./version";
import { fitJson } from "./fit";
import { orderFunds } from "./support-tools";
import {
  compactPackagesResponse,
  PACKAGES_DEFAULT_PAGE_SIZE,
  PACKAGES_FILTERED_PAGE_SIZE,
  VIEW_PROPERTY,
} from "./shape";

/**
 * Tool results longer than this are shortened, so they fit in a model's context. Claude Code keeps MCP
 * results up to 25,000 tokens by default and saves longer ones to a file; 60,000 characters of JSON stays
 * under that.
 */
export const MAX_RESULT_CHARS = 60_000;

export type AnyTool = (ToolDefinition & { kind: "api" }) | (ExtraTool & { kind: "extra" });

export const allTools: AnyTool[] = [
  ...apiTools.map((t) => ({ ...t, kind: "api" as const })),
  ...extraTools.map((t) => ({ ...t, kind: "extra" as const })),
];

/** Write tools take a `confirm` input: without `confirm: true` they only describe what they would do. */
export function needsConfirm(tool: AnyTool): boolean {
  return tool.scope !== "roamify:read";
}

const CONFIRM_PROPERTY = {
  type: "boolean",
  description:
    "Set to true only after the user has seen what this call will do and said yes. Without it the call " +
    "changes nothing and returns a summary to show the user.",
};

/** Tools whose results have a compact view, with an extra `view` input. */
const COMPACT_VIEWS: Record<string, ((body: unknown) => unknown) | undefined> = {
  get_esim_packages: compactPackagesResponse,
};

type Schema = ToolDefinition["inputSchema"];

/** get_esim_packages through this server pages by 10 (or 50 with package filters), not the API's 50. */
function packagesSchema(schema: Schema): Schema {
  const props = schema.properties as Record<string, Record<string, unknown>>;
  const pageSize = props.pageSize ?? {};
  return {
    ...schema,
    properties: {
      ...props,
      pageSize: {
        ...pageSize,
        default: String(PACKAGES_DEFAULT_PAGE_SIZE),
        description:
          `Destinations per page, at most 250. Through this server it defaults to ${PACKAGES_DEFAULT_PAGE_SIZE}, ` +
          `or ${PACKAGES_FILTERED_PAGE_SIZE} when days, gbs or isUnlimited is set; with view: full the API's own ` +
          `default of 50 applies. Keep paging while pagination.hasNextPage is true.`,
      },
    },
  };
}

function listedSchema(tool: AnyTool): Schema {
  let schema = tool.inputSchema;
  if (tool.name === "get_esim_packages") schema = packagesSchema(schema);
  const extra: Record<string, unknown> = {};
  if (COMPACT_VIEWS[tool.name]) extra.view = VIEW_PROPERTY;
  if (needsConfirm(tool)) extra.confirm = CONFIRM_PROPERTY;
  return Object.keys(extra).length ? { ...schema, properties: { ...schema.properties, ...extra } } : schema;
}

function text(value: string, isError = false): CallToolResult {
  return { content: [{ type: "text", text: value }], ...(isError ? { isError: true } : {}) };
}

const TRUNCATION_HINTS: Record<string, string> = {
  get_esim_packages:
    "Filter by country, countryCode, days, gbs or isUnlimited, lower pageSize, or use find_esim_plans for a short ranked list.",
};

function render(value: unknown, toolName?: string): string {
  if (typeof value === "string") {
    return value.length > MAX_RESULT_CHARS
      ? `${value.slice(0, MAX_RESULT_CHARS)}\n\n[Cut at ${MAX_RESULT_CHARS} characters.]`
      : value;
  }
  return fitJson(value, MAX_RESULT_CHARS, toolName ? TRUNCATION_HINTS[toolName] : undefined);
}

async function preview(tool: AnyTool, args: Record<string, unknown>, ctx: CallContext): Promise<CallToolResult> {
  const what = tool.kind === "api" ? `${tool.method} ${tool.path}` : tool.name;
  const warning =
    tool.scope === "roamify:order"
      ? "This charges the partner's Roamify balance."
      : tool.scope === "roamify:destructive"
        ? "This cannot be undone."
        : "This changes live data.";
  const funds = tool.scope === "roamify:order" ? await orderFunds(tool.name, args, ctx) : "";
  return text(
    [
      `Not done yet: ${tool.title} needs the user's confirmation. ${warning}`,
      ...(funds ? [funds] : []),
      `It would call ${what} with:`,
      JSON.stringify(args, null, 2),
      `Show this to the user. If they say yes, call ${tool.name} again with the same inputs and "confirm": true.`,
    ].join("\n"),
  );
}

export interface ServerOptions {
  environment: Environment;
  scopes: Scope[];
  /** Tools this connection doesn't offer, whatever its scopes. */
  omit?: ReadonlySet<string>;
  ctx: CallContext;
}

export function createServer({ environment, scopes, omit = new Set(), ctx }: ServerOptions): Server {
  const granted = new Set<Scope>(scopes);
  const visible = allTools.filter((t) => granted.has(t.scope) && !omit.has(t.name));
  const byName = new Map(visible.map((t) => [t.name, t]));
  const hiddenScopes = [...new Set(allTools.filter((t) => !granted.has(t.scope)).map((t) => t.scope))];

  const server = new Server(
    { name: "roamify", title: "Roamify Partner", version: VERSION },
    {
      capabilities: { tools: {} },
      jsonSchemaValidator: new CfWorkerJsonSchemaValidator(),
      instructions: [
        `Tools for the Roamify partner API: eSIM plans, orders, top-ups, usage, vouchers, refunds, travel insurance ` +
          `and exchange rates. This connection uses the ${environment} environment (${ctx.baseUrl}).`,
        `Tools that order, change or cancel something take "confirm": first call without it to get a summary, ` +
          `show it to the user, and only call again with "confirm": true once they agree. Ordering charges the ` +
          `partner's balance. Always send a unique referenceId with an order and reuse it on a retry.`,
        hiddenScopes.length
          ? `This connection was not granted ${hiddenScopes.join(", ")}, so some tools are hidden. ` +
            `Reconnect and allow more permissions to use them.`
          : "",
        `To pick a plan for a trip, use find_esim_plans with the countries, days, data and hotspot needs; it returns ` +
          `a short ranked list. Use get_esim_plan for one plan's full details. get_esim_packages returns the whole ` +
          `catalogue and is best with filters. Prices are the partner's cost in USD, not a retail price.`,
        `For support questions: check_device says whether a customer's phone supports eSIM, find_top_ups shows an ` +
          `eSIM's usage and the top-ups it can take, and diagnose_esim gathers everything about one eSIM.`,
        omit.has("apply_insurance")
          ? `Travel insurance is look-up only here. Never ask for a passport or ID number: partners order and issue ` +
            `policies through the Roamify API.`
          : "",
        `For how-to and support questions, use search_docs. Docs: https://docs.getroamify.com`,
      ]
        .filter(Boolean)
        .join("\n"),
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: visible.map((t) => ({
      name: t.name,
      title: t.title,
      description:
        t.name === "get_esim_packages"
          ? `${t.description} Filter on the server rather than paging through everything: \`days\` and \`gbs\` ` +
            `match exactly, \`isUnlimited: true\` keeps unlimited plans, \`geography\` picks local, regional or ` +
            `global, and \`country\` includes regional and global plans that cover it. Pagination counts ` +
            `destinations; ones with no matching package are left out of the compact view, so a page can hold ` +
            `fewer than pageSize: keep paging while pagination.hasNextPage is true. In the compact view pageSize ` +
            `defaults to ${PACKAGES_DEFAULT_PAGE_SIZE}, or ${PACKAGES_FILTERED_PAGE_SIZE} when days, gbs or ` +
            `isUnlimited is set. To choose a plan for a trip with a minimum length or data amount, use find_esim_plans.`
          : t.description,
      inputSchema: listedSchema(t),
      // Stores ask for every hint, and a missing destructiveHint counts as true.
      annotations: { destructiveHint: !t.annotations.readOnlyHint, ...t.annotations },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const name = request.params.name;
    const tool = byName.get(name);
    if (!tool) {
      if (omit.has(name)) return text(`${name} is not available in this app. Use the Roamify API for it.`, true);
      const other = allTools.find((t) => t.name === name);
      return text(
        other
          ? `${name} needs the ${other.scope} permission, which this connection was not granted. ` +
              `Reconnect the Roamify MCP server and allow it.`
          : `Unknown tool: ${name}`,
        true,
      );
    }

    if (tool.needsAuth && !ctx.authorization) {
      return text("This tool needs a Roamify API token. Reconnect the Roamify MCP server and sign in.", true);
    }

    const { confirm, ...args } = (request.params.arguments ?? {}) as Record<string, unknown>;
    if (needsConfirm(tool) && confirm !== true) return preview(tool, args, ctx);

    try {
      if (tool.kind === "extra") return text(render(await tool.run(args, ctx)));
      const { view, ...apiArgs } = args;
      const shape = COMPACT_VIEWS[tool.name];
      if (
        shape &&
        tool.name === "get_esim_packages" &&
        view !== "full" &&
        apiArgs.pageSize === undefined &&
        apiArgs.packageId === undefined
      ) {
        // Package filters leave most destinations empty, so a page can cover more of them.
        const filtered = ["days", "gbs", "isUnlimited"].some((k) => apiArgs[k] !== undefined && apiArgs[k] !== false);
        apiArgs.pageSize = filtered ? PACKAGES_FILTERED_PAGE_SIZE : PACKAGES_DEFAULT_PAGE_SIZE;
      }
      const result = await callApi(tool, shape ? apiArgs : args, ctx);
      const shaped = shape && result.ok && view !== "full" ? shape(result.body) : result.body;
      const body = render(shaped, tool.name);
      return result.ok ? text(body) : text(`Roamify API returned HTTP ${result.status}.\n${body}`, true);
    } catch (error) {
      if (error instanceof ToolInputError) return text(error.message, true);
      return text(`Could not reach Roamify (${environment}): ${(error as Error).message}`, true);
    }
  });

  return server;
}
