import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { tools } from "./generated/tools";
import { callApi, ToolInputError, type CallContext } from "./roamify";
import type { Environment } from "./environments";
import { VERSION } from "./version";

/** Tool results longer than this are cut, so they fit in a model's context. */
export const MAX_RESULT_CHARS = 100_000;

const toolsByName = new Map(tools.map((t) => [t.name, t]));

function text(value: string, isError = false): CallToolResult {
  return { content: [{ type: "text", text: value }], ...(isError ? { isError: true } : {}) };
}

export function createServer(options: { environment: Environment; ctx: CallContext }): Server {
  const { environment, ctx } = options;
  const server = new Server(
    { name: "roamify", title: "Roamify", version: VERSION },
    {
      capabilities: { tools: {} },
      jsonSchemaValidator: new CfWorkerJsonSchemaValidator(),
      instructions:
        `Tools for the Roamify partner API (eSIMs, top-ups, vouchers, refunds, travel insurance, ` +
        `exchange rates). This connection uses the ${environment} environment (${ctx.baseUrl}). ` +
        `Calls use the caller's own Roamify API token. Tools that place orders charge the partner's ` +
        `balance: confirm with the user first. Docs: https://docs.getroamify.com`,
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      inputSchema: t.inputSchema,
      annotations: t.annotations,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const tool = toolsByName.get(request.params.name);
    if (!tool) return text(`Unknown tool: ${request.params.name}`, true);

    if (tool.needsAuth && !ctx.authorization) {
      return text(
        "This tool needs your Roamify API token. Add the header `Authorization: Bearer <token>` " +
          "to this MCP server in your client settings. Find the token in the Roamify Partner Portal " +
          `under API Keys (use a ${environment} token).`,
        true,
      );
    }

    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    try {
      const result = await callApi(tool, args, ctx);
      let out = typeof result.body === "string" ? result.body : JSON.stringify(result.body, null, 2);
      if (!result.ok) out = `Roamify API returned HTTP ${result.status}.\n${out}`;
      if (out.length > MAX_RESULT_CHARS) {
        out =
          out.slice(0, MAX_RESULT_CHARS) +
          `\n\n[Cut at ${MAX_RESULT_CHARS} characters. Use the tool's filters, such as country or limit, to get a smaller result.]`;
      }
      return text(out, !result.ok);
    } catch (error) {
      if (error instanceof ToolInputError) return text(error.message, true);
      return text(`Could not reach the Roamify API (${environment}): ${(error as Error).message}`, true);
    }
  });

  return server;
}
