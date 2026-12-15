#!/usr/bin/env node
// Turns openapi/openapi.json (copied from RoamifyHQ/roamify-docs) into
// src/generated/tools.ts: one MCP tool per documented API operation.
// Run with `npm run generate`. The output is committed so the Worker has no
// build-time dependency on the docs repo.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const specPath = resolve(root, process.argv[2] ?? "openapi/openapi.json");
const outPath = resolve(root, "src/generated/tools.ts");
const spec = JSON.parse(readFileSync(specPath, "utf8"));

const METHODS = ["get", "post", "put", "patch", "delete"];
const DROP_KEYS = new Set(["example", "examples", "xml", "externalDocs", "deprecated", "readOnly", "writeOnly"]);

// Operations that spend the partner's balance or change state that is hard
// to undo. Their descriptions get a short warning and the destructive hint so
// MCP clients ask the user before running them.
const SPENDS_BALANCE = new Set([
  "createEsimOrder",
  "createTopUpOrder",
  "createInstantEsimOrder",
  "createVouchers",
  "createInsuranceOrder",
]);
const HARD_TO_UNDO = new Set(["revokeVoucher", "applyEsimProfile", "applyInsurance", "sendEsimSms"]);

// OAuth scope each write operation needs. Every GET needs only roamify:read.
// roamify:order  - anything that charges the balance
// roamify:manage - changes to existing eSIMs, policies and refunds
// roamify:destructive - steps that cancel something for good
const WRITE_SCOPES = {
  createEsimOrder: "roamify:order",
  createInstantEsimOrder: "roamify:order",
  createTopUpOrder: "roamify:order",
  createVouchers: "roamify:order",
  createInsuranceOrder: "roamify:order",
  applyEsimProfile: "roamify:manage",
  applyInsurance: "roamify:manage",
  createEsimLink: "roamify:manage",
  sendEsimSms: "roamify:manage",
  createRefundRequest: "roamify:manage",
  createBulkRefundRequests: "roamify:manage",
  cancelRefundRequest: "roamify:manage",
  revokeVoucher: "roamify:destructive",
};

// Roamify rejects a repeated referenceId with 409 on these, so requiring one
// makes a retried call safe: it can never place the order twice.
const IDEMPOTENT_BY_REFERENCE = {
  createEsimOrder: "get_esim_order",
  createInstantEsimOrder: "get_esim_order",
  createTopUpOrder: "get_esim_order",
  createVouchers: "list_vouchers",
  createInsuranceOrder: "get_insurance_order",
};

function snake(id) {
  return id
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();
}

function lookup(ref) {
  if (!ref.startsWith("#/")) throw new Error(`External $ref not supported: ${ref}`);
  return ref
    .slice(2)
    .split("/")
    .reduce((node, key) => {
      const next = node?.[key.replace(/~1/g, "/").replace(/~0/g, "~")];
      if (next === undefined) throw new Error(`Unresolved $ref: ${ref}`);
      return next;
    }, spec);
}

// Inline every $ref and drop keys that only matter for docs rendering.
function clean(schema, seen = []) {
  if (Array.isArray(schema)) return schema.map((s) => clean(s, seen));
  if (!schema || typeof schema !== "object") return schema;
  if (schema.$ref) {
    if (seen.includes(schema.$ref)) throw new Error(`Recursive $ref: ${schema.$ref}`);
    const { $ref, ...rest } = schema;
    return clean({ ...lookup($ref), ...rest }, [...seen, $ref]);
  }
  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (DROP_KEYS.has(key)) continue;
    out[key] = key === "properties"
      ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v, seen)]))
      : clean(value, seen);
  }
  return out;
}

function oneLine(text) {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

const tools = [];
const names = new Set();

for (const [path, item] of Object.entries(spec.paths)) {
  const shared = item.parameters ?? [];
  for (const method of METHODS) {
    const op = item[method];
    if (!op) continue;
    if (!op.operationId) throw new Error(`${method.toUpperCase()} ${path} has no operationId`);
    const name = snake(op.operationId);
    if (names.has(name)) throw new Error(`Duplicate tool name ${name}`);
    names.add(name);

    const properties = {};
    const required = [];
    const pathParams = [];
    const queryParams = [];
    const bodyParams = [];
    const notes = [];

    for (const raw of [...shared, ...(op.parameters ?? [])]) {
      const p = raw.$ref ? lookup(raw.$ref) : raw;
      if (p.in === "header" || p.in === "cookie") continue;
      if (properties[p.name]) throw new Error(`${name}: duplicate input ${p.name}`);
      const schema = clean(p.schema ?? { type: "string" });
      if (p.description) schema.description = oneLine(p.description);
      properties[p.name] = schema;
      if (p.required || p.in === "path") required.push(p.name);
      (p.in === "path" ? pathParams : queryParams).push(p.name);
    }

    let bodyMode = "none";
    if (op.requestBody) {
      const content = op.requestBody.content?.["application/json"];
      if (!content) throw new Error(`${name}: only JSON request bodies are supported`);
      const body = clean(content.schema);
      if (body.type === "object" && body.properties) {
        bodyMode = "flat";
        for (const [key, value] of Object.entries(body.properties)) {
          if (properties[key]) throw new Error(`${name}: body field ${key} clashes with a parameter`);
          properties[key] = value;
          bodyParams.push(key);
        }
        required.push(...(body.required ?? []));
        // Top-level oneOf/anyOf/allOf is rejected by several MCP clients, so
        // the rule goes into the description instead.
        for (const combo of ["oneOf", "anyOf"]) {
          if (Array.isArray(body[combo]) && body[combo].every((b) => Array.isArray(b.required))) {
            const groups = body[combo].map((b) => b.required.map((r) => `\`${r}\``).join(" + "));
            notes.push(`Provide ${combo === "oneOf" ? "exactly one" : "at least one"} of: ${groups.join(", ")}.`);
          } else if (body[combo]) {
            throw new Error(`${name}: unsupported ${combo} in body`);
          }
        }
        if (body.allOf) throw new Error(`${name}: unsupported allOf in body`);
      } else {
        bodyMode = "wrapped";
        properties.body = body;
        if (op.requestBody.required) required.push("body");
        bodyParams.push("body");
      }
    }

    const lookupTool = IDEMPOTENT_BY_REFERENCE[op.operationId];
    if (lookupTool) {
      if (!properties.referenceId) throw new Error(`${name}: expected a referenceId input`);
      properties.referenceId = {
        ...properties.referenceId,
        description:
          "Your unique ID for this order, for example a UUID. Required here so a retry can never order twice: " +
          "Roamify rejects a referenceId it has already seen with HTTP 409. If a call times out or returns 409, " +
          `look the order up with ${lookupTool} before trying again, and reuse the same referenceId on a retry.`,
      };
      required.push("referenceId");
    }

    let scope = "roamify:read";
    if (method !== "get") {
      scope = WRITE_SCOPES[op.operationId];
      if (!scope) throw new Error(`${name}: write operation has no scope in WRITE_SCOPES`);
    }

    const hints = { readOnlyHint: method === "get", openWorldHint: true };
    let warning = "";
    if (SPENDS_BALANCE.has(op.operationId)) {
      warning = "Charges your Roamify balance. Confirm with the user before calling.";
      hints.destructiveHint = true;
      hints.idempotentHint = false;
    } else if (HARD_TO_UNDO.has(op.operationId)) {
      warning = "Changes live data and cannot be undone. Confirm with the user before calling.";
      hints.destructiveHint = true;
      hints.idempotentHint = false;
    } else if (method !== "get") {
      hints.destructiveHint = false;
    }

    const security = op.security ?? spec.security ?? [];
    const needsAuth = security.length > 0;
    const description = [
      oneLine(op.summary) + ".",
      oneLine(op.description),
      ...notes,
      warning,
      needsAuth ? "" : "No API token needed.",
      `API: ${method.toUpperCase()} ${path}.`,
      op.externalDocs?.url ? `Docs: ${op.externalDocs.url}` : "",
    ]
      .filter(Boolean)
      .join(" ");

    tools.push({
      name,
      title: oneLine(op.summary),
      description,
      method: method.toUpperCase(),
      path,
      pathParams,
      queryParams,
      bodyParams,
      bodyMode,
      needsAuth,
      scope,
      tag: op.tags?.[0] ?? "Other",
      annotations: { title: oneLine(op.summary), ...hints },
      inputSchema: {
        type: "object",
        properties,
        ...(required.length ? { required: [...new Set(required)] } : {}),
        additionalProperties: false,
      },
    });
  }
}

const banner = `// Generated by scripts/generate-tools.mjs from openapi/openapi.json.
// Do not edit by hand: change the spec in RoamifyHQ/roamify-docs, run
// \`npm run sync-spec && npm run generate\`, and commit the result.
`;
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(
  outPath,
  `${banner}import type { ToolDefinition } from "../types";

export const SPEC_VERSION = ${JSON.stringify(spec.info?.version ?? "unknown")};

export const tools: ToolDefinition[] = ${JSON.stringify(tools, null, 2)};
`,
);
console.log(`Wrote ${tools.length} tools to ${outPath}`);
