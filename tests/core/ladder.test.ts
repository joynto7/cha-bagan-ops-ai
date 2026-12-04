import { describe, expect, it } from "vitest";
import { evaluateLadder } from "../../src/core/index.js";
import { config } from "./helpers.js";

const tiers = () => config().burnLadder.tiers;
const scenarioA = { errors: 4260, total: 30_000, observedSeconds: 300, objective: 0.999 };

describe("burn ladder (R1)", () => {
  it("records a decision for all four tiers", () => {
    const report = evaluateLadder({ ...scenarioA, tiers: tiers(), assumption: "clean_prior" });
    expect(report.tiers).toHaveLength(4);
    expect(report.tiers.every((t) => t.decision.startsWith(`tier ${t.tier}`))).toBe(true);
  });

  it("clean prior: A's 1h burn is 11.8x (erratum 5), so tier 1 has not fired yet", () => {
    const report = evaluateLadder({ ...scenarioA, tiers: tiers(), assumption: "clean_prior" });
    const t1 = report.tiers[0]!;
    expect(t1.long.burnRate).toBeCloseTo(11.8, 1);
    expect(t1.short.burnRate).toBe(142);
    expect(t1.long.assumption).toMatch(/55m before the data assumed clean/);
    expect(t1.fires).toBe(false);
    expect(t1.projectedFireSeconds).toBeGreaterThan(0);
    expect(t1.projectedFireSeconds).toBeLessThan(120);
    expect(report.singleWindow.burnRate).toBe(142);
  });

  it("sustained assumption: tier 1 fires", () => {
    const report = evaluateLadder({ ...scenarioA, tiers: tiers(), assumption: "sustained" });
    expect(report.firing?.tier).toBe(1);
  });

  it("a rate below a tier's threshold can never fire it", () => {
    const report = evaluateLadder({
      errors: 18,
      total: 25_758,
      observedSeconds: 300,
      objective: 0.999,
      tiers: tiers(),
      assumption: "clean_prior",
    });
    expect(report.tiers.slice(0, 3).every((t) => t.projectedFireSeconds === null)).toBe(true);
    expect(report.firing).toBeNull();
  });

  it("compares the exact burn: 14.396x does not fire tier 1, 14.4x does (#51)", () => {
    const at = (errors: number) =>
      evaluateLadder({
        errors,
        total: 1_000_000,
        observedSeconds: 3600,
        objective: 0.999,
        tiers: tiers(),
        assumption: "clean_prior",
      }).tiers[0]!;
    expect(at(14_396).long.burnRate).toBe(14.4); // displayed rounded…
    expect(at(14_396).fires).toBe(false); // …but not counted as 14.4x
    expect(at(14_400).fires).toBe(true);
  });
});
