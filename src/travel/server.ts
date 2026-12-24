/** The traveller app: a public, read-only MCP server for the app stores. No sign-in and no Roamify token. */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { ToolInputError } from "../roamify";
import { VERSION } from "../version";
import { CARDS_HTML, CARDS_META, CARDS_MIME, CARDS_RESOURCE, CARDS_URI, cardsResourceMeta } from "./cards";
import { inputSchemaFor, READ_ONLY, toolsFor, type TravelContext } from "./tools";

function result(value: unknown, isError = false): CallToolResult {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
}

/** The result as text for every client, plus the same data for the cards. Only the cards see the flags. */
function cardsResult(value: object, flags: Record<string, string>): CallToolResult {
  return { ...result(value), structuredContent: value as Record<string, unknown>, _meta: { [CARDS_META]: { flags } } };
}

/** `origin` is the address the store reached this server at, which it ties the cards to. */
export function createTravelServer(ctx: TravelContext, origin: string): Server {
  const tools = toolsFor(ctx.channel);
  const server = new Server(
    { name: "roamify-travel", title: "Roamify", version: VERSION },
    {
      capabilities: { tools: {}, ...(ctx.channel.cards ? { resources: {} } : {}) },
      jsonSchemaValidator: new CfWorkerJsonSchemaValidator(),
      instructions:
        "Roamify sells prepaid eSIM data plans for travellers. These tools look up plans, prices, coverage, compatible devices and " +
        "setup steps. They are read-only: they cannot place orders, take payment, or see a customer's account or eSIMs. " +
        (ctx.channel.ownedEsimTools ? "The one exception is check_esim_usage, which looks up a single eSIM by the number the traveller gives. " : "") +
        (ctx.channel.cards
          ? "Plans appear to the traveller as cards with a View on Roamify button. Do not repeat the cards in text: say which plan fits best and why. "
          : "") +
        "For help with an existing order, the traveller contacts support@getroamify.com.",
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((tool) => ({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: inputSchemaFor(tool, ctx.channel),
      annotations: { title: tool.title, ...READ_ONLY },
      ...(ctx.channel.cards && tool.cards ? { _meta: tool.cards } : {}),
    })),
  }));

  if (ctx.channel.cards) {
    const _meta = cardsResourceMeta(origin);
    server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [{ ...CARDS_RESOURCE, _meta }] }));
    server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
      if (request.params.uri !== CARDS_URI) throw new McpError(ErrorCode.InvalidParams, `Unknown resource: ${request.params.uri}`);
      return { contents: [{ uri: CARDS_URI, mimeType: CARDS_MIME, text: CARDS_HTML, _meta }] };
    });
  }

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const tool = tools.find((t) => t.name === request.params.name);
    if (!tool) return result(`Unknown tool: ${request.params.name}`, true);
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    const unknown = Object.keys(args).filter((k) => !Object.hasOwn(tool.inputSchema.properties, k));
    if (unknown.length) return result(`Unknown input: ${unknown.join(", ")}`, true);
    try {
      if (!ctx.channel.cards || !tool.cards) return result(await tool.run(args, ctx));
      const flags: Record<string, string> = {};
      return cardsResult((await tool.run(args, { ...ctx, flags })) as object, flags);
    } catch (error) {
      if (error instanceof ToolInputError) return result(error.message, true);
      console.error(`travel ${tool.name} failed`, error);
      return result("Something went wrong on Roamify's side. Try again in a moment.", true);
    }
  });

  return server;
}
