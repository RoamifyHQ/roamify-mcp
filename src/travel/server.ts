/** The traveller app: a public, read-only MCP server for the app stores. No sign-in and no Roamify token. */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ToolInputError } from "../roamify";
import { VERSION } from "../version";
import { READ_ONLY, toolsFor, type TravelContext } from "./tools";

function result(value: unknown, isError = false): CallToolResult {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
}

export function createTravelServer(ctx: TravelContext): Server {
  const tools = toolsFor(ctx.channel);
  const server = new Server(
    { name: "roamify-travel", title: "Roamify", version: VERSION },
    {
      capabilities: { tools: {} },
      jsonSchemaValidator: new CfWorkerJsonSchemaValidator(),
      instructions:
        "Roamify sells prepaid eSIM data plans for travellers. These tools look up plans, prices, coverage, compatible devices and " +
        "setup steps. They are read-only: they cannot place orders, take payment, or see a customer's account or eSIMs. " +
        (ctx.channel.ownedEsimTools ? "The one exception is check_esim_usage, which looks up a single eSIM by the number the traveller gives. " : "") +
        "For help with an existing order, the traveller contacts support@getroamify.com.",
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map(({ name, title, description, inputSchema }) => ({
      name,
      title,
      description,
      inputSchema,
      annotations: { title, ...READ_ONLY },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const tool = tools.find((t) => t.name === request.params.name);
    if (!tool) return result(`Unknown tool: ${request.params.name}`, true);
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    const unknown = Object.keys(args).filter((k) => !Object.hasOwn(tool.inputSchema.properties, k));
    if (unknown.length) return result(`Unknown input: ${unknown.join(", ")}`, true);
    try {
      return result(await tool.run(args, ctx));
    } catch (error) {
      if (error instanceof ToolInputError) return result(error.message, true);
      console.error(`travel ${tool.name} failed`, error);
      return result("Something went wrong on Roamify's side. Try again in a moment.", true);
    }
  });

  return server;
}
