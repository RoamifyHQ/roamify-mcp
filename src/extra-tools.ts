import { tools } from "./generated/tools";
import { callApi, ToolInputError, type ApiResult, type CallContext } from "./roamify";
import type { Scope, ToolDefinition } from "./types";
import { findEsimPlans, getEsimPlan } from "./plans";
import { checkDevice, findTopUps } from "./support-tools";

/** A tool that is not a single API call: it combines calls or reads the docs. */
export interface ExtraTool {
  name: string;
  title: string;
  description: string;
  scope: Scope;
  needsAuth: boolean;
  annotations: ToolDefinition["annotations"];
  inputSchema: ToolDefinition["inputSchema"];
  run(args: Record<string, unknown>, ctx: CallContext): Promise<unknown>;
}

export const DOCS_URL = "https://docs.getroamify.com";
const MAX_BATCH = 10;

const apiTool = (name: string): ToolDefinition => {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`Missing generated tool ${name}`);
  return tool;
};

function summarize(result: ApiResult | Error) {
  if (result instanceof Error) return { ok: false, error: result.message };
  return result.ok ? { ok: true, data: result.body } : { ok: false, status: result.status, error: result.body };
}

function iccidList(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new ToolInputError("iccids must be a list of 1 to 10 ICCIDs");
  const list = [...new Set(value.map((v) => String(v).trim()).filter(Boolean))];
  if (list.length === 0 || list.length > MAX_BATCH) throw new ToolInputError("iccids must be a list of 1 to 10 ICCIDs");
  return list;
}

const checkUsage: ExtraTool = {
  name: "check_usage",
  title: "Check usage for several eSIMs",
  description:
    "Check data usage for up to 10 eSIMs in one call. Returns one entry per ICCID with the same data as get_esim_usage, " +
    "or the error for that ICCID. Use it for questions like 'which of my customers are running low on data?'.",
  scope: "roamify:read",
  needsAuth: true,
  annotations: { title: "Check usage for several eSIMs", readOnlyHint: true, openWorldHint: true },
  inputSchema: {
    type: "object",
    properties: {
      iccids: {
        type: "array",
        items: { type: "string" },
        minItems: 1,
        maxItems: MAX_BATCH,
        description: "The ICCIDs to check, 1 to 10.",
      },
    },
    required: ["iccids"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const iccids = iccidList(args.iccids);
    const usage = apiTool("get_esim_usage");
    const results = await Promise.all(
      iccids.map((iccid) => callApi(usage, { iccid }, ctx).catch((e: Error) => e)),
    );
    return iccids.map((iccid, i) => ({ iccid, ...summarize(results[i]) }));
  },
};

const diagnoseEsim: ExtraTool = {
  name: "diagnose_esim",
  title: "Diagnose an eSIM",
  description:
    "Gather everything needed to answer a support question about one eSIM in a single call: its details and status " +
    "(get_esim), its recent events (get_esim_events), and, when it has an ICCID, its data usage (get_esim_usage) and " +
    "package history (get_esim_packages_history). Look at the status, whether a profile was generated and installed, " +
    "the latest events, and how much data is left, then explain the problem and the next step to the customer. " +
    "Provide exactly one of `iccid` or `esimId`.",
  scope: "roamify:read",
  needsAuth: true,
  annotations: { title: "Diagnose an eSIM", readOnlyHint: true, openWorldHint: true },
  inputSchema: {
    type: "object",
    properties: {
      iccid: { type: "string", description: "The eSIM's ICCID." },
      esimId: { type: "string", description: "The eSIM ID from the order, for an eSIM without an ICCID yet." },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const iccid = typeof args.iccid === "string" && args.iccid.trim() ? args.iccid.trim() : undefined;
    const esimId = typeof args.esimId === "string" && args.esimId.trim() ? args.esimId.trim() : undefined;
    if (!iccid === !esimId) throw new ToolInputError("Provide exactly one of iccid or esimId.");
    const id = iccid ? { iccid } : { esimId: esimId! };

    const esim = await callApi(apiTool("get_esim"), id, ctx).catch((e: Error) => e);
    // An eSIM looked up by esimId may already have an ICCID; use it for usage.
    const foundIccid =
      iccid ??
      (!(esim instanceof Error) && esim.ok
        ? ((esim.body as { data?: { iccid?: unknown } })?.data?.iccid as string | undefined)
        : undefined);

    const [events, usage, history] = await Promise.all([
      callApi(apiTool("get_esim_events"), id, ctx).catch((e: Error) => e),
      foundIccid ? callApi(apiTool("get_esim_usage"), { iccid: foundIccid }, ctx).catch((e: Error) => e) : null,
      foundIccid
        ? callApi(apiTool("get_esim_packages_history"), { iccid: foundIccid }, ctx).catch((e: Error) => e)
        : null,
    ]);

    return {
      lookedUpBy: id,
      esim: summarize(esim),
      events: summarize(events),
      usage: usage ? summarize(usage) : { ok: false, error: "No ICCID yet, so no usage data." },
      packageHistory: history ? summarize(history) : { ok: false, error: "No ICCID yet, so no package history." },
    };
  },
};

interface DocSection {
  url: string;
  title: string;
  text: string;
}

const DOCS_CACHE_SECONDS = 3600;

async function loadDocs(fetcher: typeof fetch): Promise<DocSection[]> {
  const url = `${DOCS_URL}/llms-full.txt`;
  const cache = typeof caches !== "undefined" ? (caches as unknown as { default: Cache }).default : undefined;
  let response = cache ? await cache.match(url) : undefined;
  if (!response) {
    const fresh = await fetcher(new Request(url, { headers: { accept: "text/plain" } }));
    if (!fresh.ok) throw new Error(`The docs returned HTTP ${fresh.status}`);
    const body = await fresh.text();
    response = new Response(body, {
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": `max-age=${DOCS_CACHE_SECONDS}` },
    });
    if (cache) await cache.put(url, response.clone()).catch(() => undefined);
  }
  return splitDocs(await response.text());
}

/** Splits llms-full.txt into pages, then pages into sections at ## headings. */
export function splitDocs(full: string): DocSection[] {
  const pages = full.split(/\n---\n/);
  const sections: DocSection[] = [];
  for (const page of pages) {
    const source = page.match(/<!--\s*source:\s*(\S+)\s*-->/)?.[1] ?? DOCS_URL;
    const pageTitle = page.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? "Roamify docs";
    const parts = page.split(/\n(?=##\s)/);
    for (const part of parts) {
      const heading = part.match(/^##\s+(.+)$/m)?.[1]?.trim();
      const text = part.replace(/<!--[\s\S]*?-->/g, "").trim();
      if (text.length < 40) continue;
      const anchor = heading
        ? "#" + heading.toLowerCase().replace(/[`*_]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
        : "";
      sections.push({ url: source + anchor, title: heading ? `${pageTitle}: ${heading}` : pageTitle, text });
    }
  }
  return sections;
}

export function rankSections(sections: DocSection[], query: string, limit: number): DocSection[] {
  const terms = [...new Set(query.toLowerCase().match(/[a-z0-9/._-]{2,}/g) ?? [])];
  if (terms.length === 0) return [];
  return sections
    .map((s) => {
      const title = s.title.toLowerCase();
      const body = s.text.toLowerCase();
      let score = 0;
      let matched = 0;
      for (const term of terms) {
        const inTitle = title.includes(term);
        const count = body.split(term).length - 1;
        if (inTitle || count) matched++;
        score += (inTitle ? 5 : 0) + Math.min(count, 5);
      }
      // Sections that match every word rank first.
      return { s, score: score * (matched / terms.length) ** 2 };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((r) => r.s);
}

const searchDocs: ExtraTool = {
  name: "search_docs",
  title: "Search the Roamify docs",
  description:
    "Search the Roamify partner documentation (guides, API reference, errors, FAQ) and return the best matching " +
    "sections with links. Use it to answer how-to and support questions, or to look up an error message. " +
    "No API token needed.",
  scope: "roamify:read",
  needsAuth: false,
  annotations: { title: "Search the Roamify docs", readOnlyHint: true, openWorldHint: true },
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string", description: "What to look for, for example 'eSIM not connecting' or 'error 409'." },
      limit: { type: "integer", minimum: 1, maximum: 10, description: "How many sections to return. Default 5." },
    },
    required: ["query"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const query = String(args.query ?? "").trim();
    if (!query) throw new ToolInputError("query is required");
    const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 10);
    const sections = await loadDocs(ctx.fetch ?? fetch);
    const hits = rankSections(sections, query, limit).map((s) => ({
      title: s.title,
      url: s.url,
      text: s.text.length > 4000 ? s.text.slice(0, 4000) + " …" : s.text,
    }));
    return hits.length ? hits : { results: [], note: `Nothing matched. Browse ${DOCS_URL} instead.` };
  },
};

export const extraTools: ExtraTool[] = [findEsimPlans, getEsimPlan, checkDevice, findTopUps, checkUsage, diagnoseEsim, searchDocs];
