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

/** Tool results longer than this are cut, so they fit in a model's context. */
export const MAX_RESULT_CHARS = 100_000;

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

function listedSchema(tool: AnyTool) {
  if (!needsConfirm(tool)) return tool.inputSchema;
  return { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, confirm: CONFIRM_PROPERTY } };
}

function text(value: string, isError = false): CallToolResult {
  return { content: [{ type: "text", text: value }], ...(isError ? { isError: true } : {}) };
}

const TRUNCATION_HINTS: Record<string, string> = {
  get_esim_packages:
    "Filter by countryCode, days, gbs or isUnlimited, lower pageSize, or use find_esim_plans for a short ranked list.",
};

function render(value: unknown, toolName?: string): string {
  if (typeof value === "string") {
    return value.length > MAX_RESULT_CHARS
      ? `${value.slice(0, MAX_RESULT_CHARS)}\n\n[Cut at ${MAX_RESULT_CHARS} characters.]`
      : value;
  }
  return fitJson(value, MAX_RESULT_CHARS, toolName ? TRUNCATION_HINTS[toolName] : undefined);
}

function preview(tool: AnyTool, args: Record<string, unknown>): CallToolResult {
  const what = tool.kind === "api" ? `${tool.method} ${tool.path}` : tool.name;
  const warning =
    tool.scope === "roamify:order"
      ? "This charges the partner's Roamify balance."
      : tool.scope === "roamify:destructive"
        ? "This cannot be undone."
        : "This changes live data.";
  return text(
    [
      `Not done yet: ${tool.title} needs the user's confirmation. ${warning}`,
      `It would call ${what} with:`,
      JSON.stringify(args, null, 2),
      `Show this to the user. If they say yes, call ${tool.name} again with the same inputs and "confirm": true.`,
    ].join("\n"),
  );
}

export interface ServerOptions {
  environment: Environment;
  scopes: Scope[];
  ctx: CallContext;
}

export function createServer({ environment, scopes, ctx }: ServerOptions): Server {
  const granted = new Set<Scope>(scopes);
  const visible = allTools.filter((t) => granted.has(t.scope));
  const byName = new Map(visible.map((t) => [t.name, t]));
  const hiddenScopes = [...new Set(allTools.filter((t) => !granted.has(t.scope)).map((t) => t.scope))];

  const server = new Server(
    { name: "roamify", title: "Roamify", version: VERSION },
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
      description: t.description,
      inputSchema: listedSchema(t),
      annotations: t.annotations,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const name = request.params.name;
    const tool = byName.get(name);
    if (!tool) {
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
    if (needsConfirm(tool) && confirm !== true) return preview(tool, args);

    try {
      if (tool.kind === "extra") return text(render(await tool.run(args, ctx)));
      const result = await callApi(tool, args, ctx);
      const body = render(result.body, tool.name);
      return result.ok ? text(body) : text(`Roamify API returned HTTP ${result.status}.\n${body}`, true);
    } catch (error) {
      if (error instanceof ToolInputError) return text(error.message, true);
      return text(`Could not reach Roamify (${environment}): ${(error as Error).message}`, true);
    }
  });

  return server;
}
