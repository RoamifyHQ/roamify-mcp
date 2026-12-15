// Local server for trying the MCP server: builds the Vercel function and serves
// it on http://localhost:8787. Without Redis variables it keeps sign-ins in memory.
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
execFileSync(process.execPath, [`${root}scripts/build-vercel.mjs`], { stdio: "inherit" });
process.env.MEMORY_STORE ??= "1";
const { default: handler } = await import(pathToFileURL(`${root}.vercel/output/functions/index.func/index.mjs`).href);

const port = Number(process.env.PORT ?? 8787);
createServer(handler).listen(port, "127.0.0.1", () => {
  console.log(`Roamify MCP server at http://localhost:${port}/mcp`);
});
