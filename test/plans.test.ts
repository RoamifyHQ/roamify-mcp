import { describe, expect, it } from "vitest";
import { describeData, findEsimPlans, getEsimPlan } from "../src/plans";
import { fitJson } from "../src/fit";
import type { CallContext } from "../src/roamify";

const UNLIMITED = 9007199254740991;

const pkg = (id: string, day: number, price: number, gb: number | "unl", extra: Record<string, unknown> = {}) => ({
  packageId: id,
  package: id,
  activation: "first-use",
  day,
  price,
  isUnlimited: gb === "unl",
  dataAmount: gb === "unl" ? UNLIMITED : gb * 1024,
  dataUnit: "MB",
  withHotspot: true,
  withUsageCheck: true,
  requirements: { travelDate: false },
  notes: [],
  ...extra,
});

const japan = {
  countryName: "Japan",
  countryCode: "JP",
  geography: "local",
  signals: [{ code: "JP", name: "Japan", networks: ["5G"], carriers: ["SoftBank"] }],
  packages: [
    pkg("jp-7d-3gb", 7, 4, 3),
    pkg("jp-15d-10gb", 15, 12, 10),
    pkg("jp-15d-20gb-nohotspot", 15, 9, 20, { withHotspot: false }),
    pkg("jp-30d-unl", 30, 25, "unl", {
      withThrottle: true,
      throttle: { throttleSpeed: 128, throttleSpeedUnit: "kbps", throttleThreshold: 2, throttleThresholdUnit: "gb" },
    }),
  ],
};
const korea = {
  countryName: "South Korea",
  countryCode: "KR",
  geography: "local",
  signals: [{ code: "KR", name: "South Korea", networks: ["5G"], carriers: ["KT"] }],
  packages: [pkg("kr-15d-10gb", 15, 8, 10)],
};
const asia = {
  countryName: "Asia",
  countryCode: "AS",
  geography: "regional",
  signals: [
    { code: "JP", name: "Japan", networks: ["4G"], carriers: ["KDDI"] },
    { code: "KR", name: "South Korea", networks: ["4G"], carriers: ["SKT"] },
    { code: "TH", name: "Thailand", networks: ["4G"], carriers: ["AIS"] },
  ],
  packages: [pkg("asia-15d-10gb", 15, 18, 10), pkg("asia-30d-20gb", 30, 30, 20)],
};
const countries = [
  { code: "JP", name: "Japan", geography: "local" },
  { code: "KR", name: "South Korea", geography: "local" },
  { code: "AS", name: "Asia", geography: "regional" },
];

function context(calls: URL[] = []): CallContext {
  return {
    baseUrl: "https://api.getroamify.com",
    authorization: "Bearer t",
    userAgent: "test",
    fetch: (async (req: Request) => {
      const url = new URL(req.url);
      calls.push(url);
      if (url.pathname === "/api/esim/countries") return Response.json({ status: "success", data: { countries } });
      const country = url.searchParams.get("country");
      const packageId = url.searchParams.get("packageId");
      let dests = country === "Japan" ? [japan, asia] : country === "South Korea" ? [korea, asia] : [];
      if (packageId) {
        dests = [japan, korea, asia]
          .map((d) => ({ ...d, packages: d.packages.filter((p) => p.packageId === packageId) }))
          .filter((d) => d.packages.length);
      }
      return Response.json({ status: "success", data: { packages: dests }, pagination: { hasNextPage: false } });
    }) as typeof fetch,
  };
}

describe("find_esim_plans", () => {
  it("ranks one country's plans that fit the trip, cheapest first", async () => {
    const calls: URL[] = [];
    const result: any = await findEsimPlans.run({ countries: ["jp"], days: 10, dataGb: 5, hotspot: true }, context(calls));
    expect(result.plans.map((p: any) => p.packageId)).toEqual(["jp-15d-10gb", "asia-15d-10gb", "jp-30d-unl", "asia-30d-20gb"]);
    expect(result.plans[0]).toMatchObject({ partnerPriceUsd: 12, pricePerGbUsd: 1.2, pricePerDayUsd: 0.8, data: "10 GB" });
    expect(result.plans[0].networks.JP.carriers).toEqual(["SoftBank"]);
    // Codes are turned into the country name, so regional plans come back too.
    expect(calls.find((u) => u.pathname === "/api/esim/packages")!.searchParams.get("country")).toBe("Japan");
  });

  it("keeps only plans that cover every country on a multi-country trip, with one catalogue query", async () => {
    const calls: URL[] = [];
    const result: any = await findEsimPlans.run({ countries: ["Japan", "KR"] }, context(calls));
    expect(result.plans.map((p: any) => p.packageId)).toEqual(["asia-15d-10gb", "asia-30d-20gb"]);
    expect(calls.filter((u) => u.pathname === "/api/esim/packages")).toHaveLength(1);
    expect(Object.keys(result.plans[0].networks)).toEqual(["JP", "KR"]);
  });

  it("describes unlimited plans honestly and ranks them last on price per GB", async () => {
    const result: any = await findEsimPlans.run({ countries: ["JP"], sort: "price_per_gb" }, context());
    const unl = result.plans.at(-1);
    expect(unl.packageId).toBe("jp-30d-unl");
    expect(unl.data).toBe("Unlimited, slows to 128 kbps after 2 GB");
    expect(unl.pricePerGbUsd).toBeUndefined();
  });

  it("passes unlimitedOnly and geography to the API as filters", async () => {
    const calls: URL[] = [];
    await findEsimPlans.run({ countries: ["JP"], unlimitedOnly: true, geography: "local" }, context(calls));
    const sent = calls.find((u) => u.pathname === "/api/esim/packages")!.searchParams;
    expect(sent.get("isUnlimited")).toBe("true");
    expect(sent.get("geography")).toBe("local");
  });

  it("says why nothing matched", async () => {
    const result: any = await findEsimPlans.run({ countries: ["JP"], maxPriceUsd: 1 }, context());
    expect(result.plans).toEqual([]);
    expect(result.note).toContain("Loosen");
  });

  it("refuses a country that isn't in the list", async () => {
    await expect(findEsimPlans.run({ countries: ["Atlantis"] }, context())).rejects.toThrow(/Atlantis/);
  });
});

describe("get_esim_plan", () => {
  it("returns one plan with setup and coverage", async () => {
    const plan: any = await getEsimPlan.run({ packageId: "asia-30d-20gb" }, context());
    expect(plan.packageId).toBe("asia-30d-20gb");
    expect(plan.coverage.map((c: any) => c.code)).toEqual(["JP", "KR", "TH"]);
    expect(plan.setup.travelDateRequired).toBe(false);
  });

  it("says when the package doesn't exist", async () => {
    const plan: any = await getEsimPlan.run({ packageId: "nope" }, context());
    expect(plan.found).toBe(false);
  });
});

describe("describeData", () => {
  it("handles capped and plain unlimited plans", () => {
    expect(describeData({ packageId: "a", dataAmount: 512, dataUnit: "MB" })).toBe("0.5 GB");
    expect(describeData({ packageId: "b", isUnlimited: true, dataAmount: UNLIMITED })).toBe("Unlimited");
  });
});

describe("fitJson", () => {
  const big = {
    status: "success",
    data: {
      packages: Array.from({ length: 300 }, (_, i) => ({
        countryName: `Country ${i}`,
        packages: Array.from({ length: 20 }, (_, j) => pkg(`p-${i}-${j}`, 7, 5, 1)),
      })),
    },
    pagination: { page: 1, hasNextPage: true },
  };

  it("returns pretty JSON when it fits", () => {
    const out = fitJson({ a: 1 }, 1000);
    expect(JSON.parse(out)).toEqual({ a: 1 });
  });

  it("keeps a large packages response valid JSON and says what it shortened", () => {
    const out = fitJson(big, 100_000, "Use filters.");
    expect(out.length).toBeLessThanOrEqual(100_000);
    const parsed = JSON.parse(out);
    expect(parsed.pagination).toEqual({ page: 1, hasNextPage: true });
    expect(parsed._truncated.message).toContain("Use filters.");
    expect(parsed._truncated.lists.length).toBeGreaterThan(0);
    expect(parsed.data.packages.length).toBeGreaterThan(0);
    expect(parsed.data.packages.length).toBeLessThan(300);
  });

  it("never cuts the JSON text, even with a tiny limit", () => {
    const out = fitJson(big, 2_000);
    expect(out.length).toBeLessThanOrEqual(2_000);
    expect(() => JSON.parse(out)).not.toThrow();
  });
});

describe("compactPackagesResponse", () => {
  it("leaves out destinations with no matching package", async () => {
    const { compactPackagesResponse } = await import("../src/shape");
    const out: any = compactPackagesResponse({
      data: { packages: [{ ...japan, packages: [] }, korea] },
      pagination: { page: 1, hasNextPage: false },
    });
    expect(out.destinations.map((d: any) => d.code)).toEqual(["KR"]);
    expect(out.destinationsWithNoMatch).toBe(1);
  });
});

describe("matchDevices", () => {
  it("needs the model number to match", async () => {
    const { matchDevices } = await import("../src/support-tools");
    const list = [
      { brand: "Apple", name: "iPhone 13 series", model: "iPhone 13 / iPhone 13 mini" },
      { brand: "Apple", name: "iPhone 14 series", model: "iPhone 14 / iPhone 14 Plus" },
      { brand: "Google", name: "Pixel 8 series", model: "Pixel 8 / Pixel 8 Pro / Pixel 8a" },
    ];
    expect(matchDevices("my iPhone 14 plus", list).matches.map((m) => m.device.name)).toEqual(["iPhone 14 series"]);
    expect(matchDevices("pixel 8a", list).matches[0].score).toBe(1);
    expect(matchDevices("iphone 15", list).matches).toEqual([]);
  });
});

describe("review fixes", () => {
  it("doesn't call a smaller model listed because a bigger one is", async () => {
    const { matchDevices } = await import("../src/support-tools");
    const list = [
      { brand: "Huawei", name: "Huawei P40 Pro", model: "Huawei P40 Pro" },
      { brand: "Samsung", name: "Samsung Galaxy S21 series", model: "Samsung Galaxy S21 / S21+ / S21 Ultra" },
    ];
    expect(matchDevices("Huawei P40", list).matches[0].exact).toBe(false);
    expect(matchDevices("Samsung", list).matches.every((m) => !m.exact)).toBe(true);
    expect(matchDevices("galaxy s21+", list).matches[0].exact).toBe(true);
    expect(matchDevices("S21 Ultra", list).matches[0].exact).toBe(true);
  });

  it("keeps data when the truncation note is long", () => {
    const value: Record<string, unknown> = {};
    for (let k = 0; k < 60; k++) value[`list_with_a_long_name_${k}`] = Array.from({ length: 200 }, (_, i) => ({ i, pad: "x".repeat(20) }));
    const out = JSON.parse(fitJson(value, 20_000));
    expect(out._truncated.message).not.toContain("could not be shortened");
    expect(Object.keys(out).length).toBeGreaterThan(1);
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(20_000);
  });

  it("only reports lists that are still in the result", () => {
    const value = { outer: Array.from({ length: 100 }, (_, i) => ({ i, inner: Array.from({ length: 50 }, () => "y".repeat(30)) })) };
    const out = JSON.parse(fitJson(value, 8_000));
    for (const l of out._truncated.lists) {
      if (l.listsShortened) expect(l.listsShortened).toBeLessThanOrEqual(out.outer.length);
    }
  });

  it("treats an unknown data amount as unknown, not unlimited", async () => {
    const odd = { ...pkg("jp-odd", 15, 1, 1), dataAmount: -1 };
    const japanOdd = { ...japan, packages: [...japan.packages, odd] };
    const ctx = context();
    const orig = ctx.fetch!;
    ctx.fetch = (async (req: Request) => {
      const url = new URL(req.url);
      if (url.pathname === "/api/esim/packages") {
        return Response.json({ data: { packages: [japanOdd] }, pagination: { hasNextPage: false } });
      }
      return orig(req);
    }) as typeof fetch;
    const filtered: any = await findEsimPlans.run({ countries: ["JP"], dataGb: 5 }, ctx);
    expect(filtered.plans.map((p: any) => p.packageId)).not.toContain("jp-odd");
    const perGb: any = await findEsimPlans.run({ countries: ["JP"], sort: "price_per_gb" }, ctx);
    expect(perGb.plans.at(-1).packageId).toBe("jp-odd");
  });

  it("shows the price range of the packages returned", async () => {
    const { compactPackagesResponse } = await import("../src/shape");
    const out: any = compactPackagesResponse({ data: { packages: [{ ...japan, minPrice: 1, maxPrice: 99 }] } });
    expect(out.destinations[0].priceRangeUsd).toEqual([4, 25]);
  });
});

describe("orderFunds", () => {
  it("doesn't compare a non-USD balance with a USD total", async () => {
    const { orderFunds } = await import("../src/support-tools");
    const ctx = context();
    const orig = ctx.fetch!;
    ctx.fetch = (async (req: Request) => {
      if (new URL(req.url).pathname === "/api/balance") return Response.json({ data: { balance: 100, currency: "EUR" } });
      return orig(req);
    }) as typeof fetch;
    const text = await orderFunds("create_esim_order", { items: [{ packageId: "jp-7d-3gb", quantity: 2 }] }, ctx);
    expect(text).toContain("Estimated total: 8 USD");
    expect(text).toContain("can't be compared");
    expect(text).not.toContain("covers");
  });
});
