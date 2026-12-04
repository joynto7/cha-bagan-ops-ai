import { describe, expect, it } from "vitest";
import { ScenarioNotFoundError } from "../../src/app/observe.js";
import { harness, sre } from "./harness.js";

describe("observe use case", () => {
  it("opens an incident and records the three Observe events in order", async () => {
    const h = harness();
    const { incident } = await h.observe.replay("A", "corrected", sre);
    expect(incident).toMatchObject({ status: "DETECTED", severity: "SEV-1" });
    const history = await h.audit.history(incident!.id);
    expect(history.map((e) => e.type)).toEqual([
      "incident_detected",
      "indicator_computed",
      "severity_changed",
    ]);
    expect(history.every((e) => e.actor.id === sre.id)).toBe(true);
    expect(history[2]).toMatchObject({ before: null, after: "SEV-1" });
  });

  it("B: SEV-2 for an unhealthy canary; the SLI excludes it", async () => {
    const { incident, assessment } = await harness().observe.replay("B", "corrected", sre);
    expect(incident?.severity).toBe("SEV-2");
    expect(assessment.blastRadius.canary?.healthy).toBe(false);
    expect(assessment.sli.requests.value.errors).toBe(18);
  });

  it("C: SEV-3 with shed rate, not an outage", async () => {
    const { incident, assessment } = await harness().observe.replay("C", "corrected", sre);
    expect(incident?.severity).toBe("SEV-3");
    expect(assessment.blastRadius.shed?.rate).toBe(0.3);
  });

  it("D: retries are charged once", async () => {
    const { assessment } = await harness().observe.replay("D", "corrected", sre);
    expect(assessment.sli.requests.value.errorRate).toBe(0.04);
    expect(assessment.blastRadius.retry.budgetChargedOnce).toBe(true);
  });

  it("E: SEV-2 naming the crash-looping pod", async () => {
    const { incident } = await harness().observe.replay("E", "corrected", sre);
    expect(incident?.severity).toBe("SEV-2");
    expect(incident!.assessment.severity.reasons.join(" ")).toMatch(/CrashLoopBackOff/);
  });

  it("ingests once; a second replay reads stored observations and reuses the open incident", async () => {
    const h = harness();
    const first = await h.observe.replay("A", "corrected", sre);
    const second = await h.observe.replay("A", "corrected", sre);
    expect(first.ingested).toBe(true);
    expect(second.ingested).toBe(false);
    expect(h.loads()).toBe(1);
    expect(second.incident!.id).toBe(first.incident!.id);
  });

  it("SLO 99.9% -> 99% recomputes from storage and records the severity change", async () => {
    const h = harness();
    const { incident } = await h.observe.replay("A", "corrected", sre);
    h.setObjective(0.99);
    const updated = await h.observe.recompute(incident!.id, sre);
    expect(h.loads()).toBe(1);
    expect(updated.assessment.ladder.singleWindow.burnRate).toBe(14.2);
    expect(updated.severity).toBe("SEV-2");
    const types = (await h.audit.history(incident!.id)).map((e) => e.type);
    expect(types.slice(-2)).toEqual(["indicator_computed", "severity_changed"]);
  });

  it("five concurrent replays open one incident and attribute it once (#47)", async () => {
    const h = harness();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => h.service.replay("F", "corrected", sre)),
    );
    expect(new Set(results.map((r) => r.incident!.id)).size).toBe(1);
    expect(results.filter((r) => r.opened)).toHaveLength(1);
    const types = (await h.audit.history(results[0]!.incident!.id)).map((e) => e.type);
    expect(types.filter((t) => t === "incident_detected")).toHaveLength(1);
    expect(types.filter((t) => t === "cause_attributed")).toHaveLength(1);
  });

  it("rejects an unknown scenario", async () => {
    await expect(harness().observe.replay("Z", "corrected", sre)).rejects.toBeInstanceOf(
      ScenarioNotFoundError,
    );
  });
});
