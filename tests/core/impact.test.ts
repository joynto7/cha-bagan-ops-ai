import { describe, expect, it } from "vitest";
import { assess } from "../../src/core/index.js";
import { config, scenario } from "./helpers.js";

describe("blast radius and severity (R3)", () => {
  it("A: user-visible failures that will page within minutes are SEV-1", async () => {
    const a = assess(await scenario("A"), config());
    expect(a.severity.level).toBe("SEV-1");
    expect(a.blastRadius.userVisible).toMatchObject({ count: 4260, total: 30_000 });
    expect(a.blastRadius.affectedServices.every((s) => s.failedAttempts > 0)).toBe(true);
  });

  it("B: unhealthy canary is SEV-2 and reported, not charged to users", async () => {
    const a = assess(await scenario("B"), config());
    expect(a.severity.level).toBe("SEV-2");
    expect(a.blastRadius.canary).toMatchObject({ count: 4242, total: 4242, healthy: false });
    expect(a.severity.reasons.join(" ")).toMatch(/canary unhealthy/);
  });

  it("C: shedding within budget is SEV-3 with the shed rate", async () => {
    const a = assess(await scenario("C"), config());
    expect(a.severity.level).toBe("SEV-3");
    expect(a.severity.reasons.join(" ")).toMatch(/shedding 30\.00%/);
  });

  it("E: one crash-looping pod is SEV-2 and the pod is named", async () => {
    const set = await scenario("E");
    const a = assess(set, config());
    const pod = set.metrics.find((m) => m.labels["reason"] === "CrashLoopBackOff")!.labels["pod"]!;
    expect(a.severity.level).toBe("SEV-2");
    expect(a.blastRadius.crashLooping).toEqual([pod]);
    expect(a.severity.reasons).toContain(`pod ${pod} is in CrashLoopBackOff`);
  });

  it("severity ignores log volume", async () => {
    const set = await scenario("C");
    const noisy = {
      ...set,
      logs: Array.from({ length: 5000 }, (_, i) => ({ ...set.logs[0]!, id: `L${i}` })),
    };
    expect(assess(noisy, config()).severity).toEqual(assess(set, config()).severity);
  });

  it("lists only services with measured failures (no namespace widening)", async () => {
    const a = assess(await scenario("E"), config());
    expect(a.blastRadius.affectedServices.length).toBeLessThan(config().edge.path.length);
  });
});
