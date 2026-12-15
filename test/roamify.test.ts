import { describe, expect, it } from "vitest";
import { tools } from "../src/generated/tools";
import { buildRequest, ToolInputError } from "../src/roamify";

const ctx = { baseUrl: "https://api-dev.getroamify.com", authorization: "Bearer abc", userAgent: "test" };
const tool = (name: string) => tools.find((t) => t.name === name)!;

describe("buildRequest", () => {
  it("puts query inputs in the URL and passes the caller's token through", () => {
    const req = buildRequest(tool("get_esim_packages"), { country: "Japan", days: 7, isUnlimited: false }, ctx);
    expect(req.method).toBe("GET");
    expect(req.url).toBe("https://api-dev.getroamify.com/api/esim/packages?country=Japan&days=7&isUnlimited=false");
    expect(req.headers.get("authorization")).toBe("Bearer abc");
  });

  it("sends body inputs as JSON", async () => {
    const req = buildRequest(
      tool("create_esim_order"),
      { items: [{ packageId: "esim-japan-7days-1gb-all", quantity: 1 }], referenceId: "r1" },
      ctx,
    );
    expect(req.method).toBe("POST");
    expect(req.url).toBe("https://api-dev.getroamify.com/api/esim/order");
    expect(req.headers.get("content-type")).toBe("application/json");
    expect(await req.json()).toEqual({ items: [{ packageId: "esim-japan-7days-1gb-all", quantity: 1 }], referenceId: "r1" });
  });

  it("encodes path inputs so they cannot change the path or host", () => {
    const req = buildRequest(tool("get_voucher"), { voucherId: "../../x?y=1" }, ctx);
    expect(req.url).toBe("https://api-dev.getroamify.com/api/esim/voucher/..%2F..%2Fx%3Fy%3D1");
    const req2 = buildRequest(tool("get_voucher_by_code"), { code: "@evil.example" }, ctx);
    expect(new URL(req2.url).host).toBe("api-dev.getroamify.com");
  });

  it("rejects unknown and missing inputs", () => {
    expect(() => buildRequest(tool("get_balance"), { foo: 1 }, ctx)).toThrow(ToolInputError);
    expect(() => buildRequest(tool("revoke_voucher"), {}, ctx)).toThrow(ToolInputError);
  });

  it("sends no Authorization header when the caller gave none", () => {
    const req = buildRequest(tool("get_health"), {}, { ...ctx, authorization: null });
    expect(req.headers.has("authorization")).toBe(false);
  });
});
