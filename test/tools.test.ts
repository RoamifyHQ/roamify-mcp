import { describe, expect, it } from "vitest";
import { tools } from "../src/generated/tools";
import spec from "../openapi/openapi.json";

const operations = Object.values(spec.paths as Record<string, Record<string, any>>).flatMap((item) =>
  ["get", "post", "put", "patch", "delete"].filter((m) => item[m]).map((m) => item[m]),
);

describe("generated tools", () => {
  it("has one tool per documented operation", () => {
    expect(tools).toHaveLength(operations.length);
    expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length);
  });

  it("uses MCP-safe names and plain object schemas", () => {
    for (const tool of tools) {
      expect(tool.name).toMatch(/^[a-z][a-z0-9_]{0,63}$/);
      expect(tool.inputSchema.type).toBe("object");
      const top = tool.inputSchema as Record<string, unknown>;
      expect(top.oneOf ?? top.anyOf ?? top.allOf).toBeUndefined();
      expect(JSON.stringify(tool.inputSchema)).not.toContain("$ref");
    }
  });

  it("marks balance-spending tools as destructive and says so", () => {
    for (const name of [
      "create_esim_order",
      "create_top_up_order",
      "create_instant_esim_order",
      "create_vouchers",
      "create_insurance_order",
    ]) {
      const tool = tools.find((t) => t.name === name)!;
      expect(tool, name).toBeDefined();
      expect(tool.annotations.destructiveHint).toBe(true);
      expect(tool.annotations.readOnlyHint).toBe(false);
      expect(tool.description).toContain("Charges your Roamify balance");
    }
  });

  it("marks reads as read-only", () => {
    for (const tool of tools.filter((t) => t.method === "GET")) {
      expect(tool.annotations.readOnlyHint).toBe(true);
    }
  });

  it("knows which tools need no token", () => {
    const open = tools.filter((t) => !t.needsAuth).map((t) => t.name).sort();
    expect(open).toEqual(["get_esim_countries", "get_health", "get_insurance_countries"]);
  });

  it("covers eSIM, exchange rates and the other documented areas", () => {
    const names = tools.map((t) => t.name);
    for (const name of [
      "get_esim_packages",
      "create_esim_order",
      "apply_esim_profile",
      "get_esim_usage",
      "get_exchange_rates",
      "get_currencies",
      "get_balance",
      "create_refund_request",
      "create_insurance_order",
      "list_vouchers",
    ]) {
      expect(names).toContain(name);
    }
  });

  it("explains the refund one-of rule in the description", () => {
    const tool = tools.find((t) => t.name === "create_refund_request")!;
    expect(tool.description).toContain("exactly one of: `iccid`, `esimId`");
  });
});
