import { describe, expect, it } from "vitest";
import {
  assess,
  buildExclusionRule,
  buildExclusionRules,
  leafSeries,
  type MetricSeries,
} from "../../src/core/index.js";
import { config, scenario, withObjective } from "./helpers.js";

const series = (labels: Record<string, string>, value: number): MetricSeries => ({
  id: "m",
  name: "x",
  labels,
  windowStart: "",
  windowEnd: "",
  value,
});

describe("exclusion specifications", () => {
  it("explain what they removed in plain words", () => {
    const [canary] = buildExclusionRules(config().exclusions);
    expect(canary!.explainRequests(4242)).toBe("removed 4,242 requests: is_canary = true");
    expect(canary!.explainSeries(4242)).toBe("removed 4,242 requests: rollout = canary");
  });

  it("reject an unknown request field", () => {
    expect(() =>
      buildExclusionRule({
        id: "bad",
        enabled: true,
        description: "",
        requestMatch: { field: "no_such_field", equals: true },
        metricMatch: { label: "x", equals: "y" },
      }),
    ).toThrow(/unknown request field/);
  });

  it("skip disabled rules", () => {
    const cfg = config();
    const off = cfg.exclusions.map((e) => ({ ...e, enabled: e.id !== "active-canary" }));
    expect(buildExclusionRules(off).map((r) => r.id)).not.toContain("active-canary");
  });
});

describe("metric roll-up", () => {
  it("drops an aggregate series when its slices exist", () => {
    const leaves = leafSeries(
      [series({ rollout: "all" }, 10), series({ rollout: "stable" }, 7), series({ rollout: "canary" }, 3)],
      "all",
    );
    expect(leaves.map((s) => s.value)).toEqual([7, 3]);
  });

  it("keeps an aggregate series that has no slices", () => {
    expect(leafSeries([series({ rollout: "all", status: "503" }, 5)], "all")).toHaveLength(1);
  });
});

describe("SLI on both paths (R1)", () => {
  it("B corrected: canary removed, edge burn 0.7x, both paths agree", async () => {
    const a = assess(await scenario("B"), config());
    expect(a.sli.pathsAgree).toBe(true);
    expect(a.sli.requests.value).toMatchObject({ errors: 18, total: 25_758 });
    expect(a.sli.metrics.value).toMatchObject({ errors: 18, total: 25_758 });
    const canary = a.sli.requests.rules.find((r) => r.ruleId === "active-canary")!;
    expect(canary.removedTotal).toBe(4242);
    expect(canary.withoutRule).toMatchObject({ errors: 4260, total: 30_000 });
    expect(a.ladder.singleWindow.burnRate).toBe(0.7);
  });

  it("C: mesh rejections excluded on both paths; shed rate reported", async () => {
    const a = assess(await scenario("C"), config());
    expect(a.sli.requests.value).toMatchObject({ errors: 14, total: 21_000 });
    expect(a.sli.metrics.value).toMatchObject({ errors: 14, total: 21_000 });
    expect(a.sli.metrics.notes.join(" ")).toMatch(/no "status" label/);
    expect(a.blastRadius.shed).toMatchObject({ count: 9000, rate: 0.3, fromCounter: 9000 });
  });

  it("D: retries charged once (4%), 11.1% internally, amplification 1.08x from counters", async () => {
    const a = assess(await scenario("D"), config());
    expect(a.sli.pathsAgree).toBe(true);
    expect(a.sli.requests.value).toMatchObject({ errors: 1200, total: 30_000 });
    for (const path of [a.sli.requests, a.sli.metrics]) {
      expect(path.raw).toMatchObject({ errors: 3600, total: 32_400 });
      const retry = path.rules.find((r) => r.ruleId === "retried-attempt")!;
      expect(retry.removedTotal).toBe(2400);
      expect(retry.withoutRule.errorRate).toBeCloseTo(0.111, 3);
    }
    expect(a.blastRadius.internal.rate).toBeCloseTo(0.111, 3);
    expect(a.blastRadius.retry).toMatchObject({
      retryAttempts: 2400,
      amplificationFromRequests: 1.08,
      amplificationFromCounters: 1.08,
      budgetChargedOnce: true,
    });
  });

  it("every scenario agrees across request and metric paths", async () => {
    for (const id of "ABCDEFGH") {
      expect(assess(await scenario(id), config()).sli.pathsAgree, id).toBe(true);
    }
  });
});

describe("SLO change recomputes on the same stored data", () => {
  it("99.9% -> 99% lowers every burn tenfold without re-reading the fixture", async () => {
    const set = await scenario("A");
    const strict = assess(set, config());
    const relaxed = assess(set, withObjective(config(), 0.99));
    expect(relaxed.sli.requests.value).toEqual(strict.sli.requests.value);
    expect(strict.ladder.singleWindow.burnRate).toBe(142);
    expect(relaxed.ladder.singleWindow.burnRate).toBe(14.2);
    expect(relaxed.ladder.tiers[0]!.long.burnRate).toBeCloseTo(strict.ladder.tiers[0]!.long.burnRate / 10, 1);
    expect(relaxed.severity.level).not.toBe("SEV-1");
  });
});
