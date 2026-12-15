#!/usr/bin/env node
// Copies the latest public OpenAPI spec from RoamifyHQ/roamify-docs into
// openapi/openapi.json. Usage: npm run sync-spec [-- <branch>]
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const branch = process.argv[2] ?? "develop";
const url = `https://raw.githubusercontent.com/RoamifyHQ/roamify-docs/${branch}/public/openapi.json`;
const out = resolve(dirname(fileURLToPath(import.meta.url)), "../openapi/openapi.json");

const response = await fetch(url);
if (!response.ok) throw new Error(`GET ${url} returned ${response.status}`);
const spec = await response.json();
if (!spec.openapi || !spec.paths) throw new Error("Not an OpenAPI document");
writeFileSync(out, JSON.stringify(spec, null, 2) + "\n");
console.log(`Saved ${Object.keys(spec.paths).length} paths from ${branch} to ${out}`);
