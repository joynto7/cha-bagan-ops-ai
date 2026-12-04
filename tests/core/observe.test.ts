import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/adapters/config/yaml-config.js";
import {
  evalSettings,
  evaluateSli,
  increases,
  toOpenSlo,
  toPrometheusRules,
  type SliInput,
} from "../../src/core/index.js";

const config = loadConfig("config/platform.yaml");
const start = "2026-12-01T00:00:00.000Z";
const series = (values: (number | null)[]) => ({
  id: "s",
  name: "x",
  labels: {},
  start,
  stepSeconds: 60,
  values,
});

function sli(total: (number | null)[], good: (number | null)[], objective = 0.999): SliInput {
  return {
    id: "t",
    kind: "availability",
    subject: "edge",
    objective,
    start,
    stepSeconds: 60,
    good,
    total,
    resets: [],
  };
}

describe("counters (R8)", () => {
  it("a drop is a reset, not a negative increase; a missing scrape is no data, credited after the gap", () => {
    const r = increases(series([100, 150, 20, 50, null, null, 90]));
    expect(r.steps).toEqual([0, 50, 20, 30, null, null, 40]);
    expect(r.resets).toHaveLength(1);
    expect(r.resets[0]).toMatchObject({ from: 150, to: 20 });
  });
});

describe("SLO evaluation over 1-minute counters (R8)", () => {
  const minutes = 3 * 24 * 60;
  const total = Array.from({ length: minutes }, () => 100);

  it("all four tiers judged; a fresh burn fires tier 1 under occurrences and timeslices alike", () => {
    const good = total.map((t, i) => (i >= minutes - 20 ? t - 50 : t));
    const e = evaluateSli(sli(total, good), evalSettings(config));
    expect(e.tiers.map((t) => t.tier)).toEqual([1, 2, 3, 4]);
    expect(e.tiers[0]!.occurrences.verdict).toBe("fire");
    expect(e.tiers[0]!.timeslices.verdict).toBe("fire");
    expect(e.firstFire).not.toBeNull();
  });

  it("occurrences and timeslices differ: many minutes each slightly bad burn timeslices, not occurrences", () => {
    // every minute has exactly 1 bad event in 100 → 1% bad events, but EVERY minute misses 99.9 %
    const good = total.map((t) => t - 1);
    const e = evaluateSli(sli(total, good, 0.995), evalSettings(config));
    expect(e.tiers[0]!.occurrences.longBurn).toBeCloseTo(2, 5);
    expect(e.tiers[0]!.timeslices.longBurn).toBeCloseTo(200, 5);
    expect(e.tiers[0]!.occurrences.verdict).toBe("ok");
    expect(e.tiers[0]!.timeslices.verdict).toBe("fire");
  });

  it("low-traffic guard: too few events in the short window → guarded, not paged", () => {
    const tiny = total.map((_, i) => (i >= minutes - 30 ? (i % 10 === 0 ? 1 : 0) : 0));
    const e = evaluateSli(
      sli(
        tiny,
        tiny.map(() => 0),
      ),
      evalSettings(config),
    );
    expect(e.tiers[0]!.verdict).toBe("guarded");
    expect(e.firing).toBe(false);
    expect(e.episodes.some((x) => x.kind === "guarded")).toBe(true);
  });

  it("a scrape gap longer than no_data_after raises a no-data alert, never a silent OK", () => {
    const t = total.map((v, i) => (i >= 1000 && i < 1012 ? null : v));
    const e = evaluateSli(sli(t, t), evalSettings(config));
    const nd = e.episodes.find((x) => x.kind === "no_data");
    expect(nd).toBeDefined();
    expect(Date.parse(nd!.from) - Date.parse(e.gaps[0]!.from)).toBe(config.observe.noDataAfterSeconds * 1000);
    const live = evaluateSli(
      sli([...total.slice(0, -10), ...Array(10).fill(null)], total),
      evalSettings(config),
    );
    expect(live.tiers[0]!.verdict).toBe("no_data");
  });

  it("less history than a tier's long window is not judged", () => {
    const short = Array.from({ length: 120 }, () => 100);
    const e = evaluateSli(
      sli(
        short,
        short.map(() => 0),
      ),
      evalSettings(config),
    );
    expect(e.tiers[0]!.verdict).toBe("fire"); // 2 h covers the 1 h window
    expect(e.tiers[1]!.verdict).toBe("short_history"); // but not the 6 h one
  });

  it("export: Prometheus rules carry every tier + no-data; OpenSLO carries the budgeting method", () => {
    const def = {
      id: "edge:availability",
      kind: "availability" as const,
      subject: "gateway-edge",
      objective: 0.999,
      totalSelector: 'http_requests_total{service="gateway-edge"}',
      goodSelector: null,
      badSelector: 'http_requests_errors_total{service="gateway-edge"}',
    };
    const s = { ...evalSettings(config, "timeslices") };
    const prom = toPrometheusRules([def], s);
    for (const t of config.burnLadder.tiers) expect(prom).toContain(`burn-tier-${t.tier}`);
    expect(prom).toContain("absent_over_time");
    expect(prom).toContain(`>= ${config.observe.lowTrafficMinEvents}`);
    const slo = toOpenSlo([def], s);
    expect(slo).toContain("budgetingMethod: Timeslices");
    expect(slo).toContain("apiVersion: openslo/v1");
  });
});
