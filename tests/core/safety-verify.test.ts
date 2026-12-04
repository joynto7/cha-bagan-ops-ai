import { describe, expect, it } from "vitest";
import { RulesReasoning } from "../../src/adapters/reasoning/rules.js";
import {
  assess,
  attribute,
  budgetConsumed,
  checkSafety,
  planRecovery,
  verifyRecovery,
  type Approval,
  type Channel,
  type IndicatorBucket,
  type ObservationSet,
  type PostActionWindow,
} from "../../src/core/index.js";
import { config, scenario } from "./helpers.js";

const rules = new RulesReasoning();
async function run(id: string) {
  const set: ObservationSet = await scenario(id);
  const cfg = config();
  const assessment = assess(set, cfg);
  const attribution = attribute(set, assessment, await rules.classifyLogs(set.logs), cfg);
  return { set, cfg, assessment, attribution, plan: planRecovery(attribution, assessment, set, cfg) };
}
const engineer: Approval = {
  actor: { id: "pe-demo", role: "platform-engineer" },
  at: "2026-12-03T02:06:00+06:00",
  note: "reviewed the diff",
};
const rollback = (plan: Awaited<ReturnType<typeof run>>["plan"]) =>
  plan.actions.find((a) => a.level === "roll_back")!;
const gate = (r: Awaited<ReturnType<typeof run>>, channel: Channel, approval: Approval | null) =>
  checkSafety({
    action: rollback(r.plan),
    channel,
    approval,
    autonomy: "L1",
    l3Allowlist: r.cfg.autonomy.l3Allowlist,
  });

function window(
  observedValue: string,
  metricValue: number,
  perBucket: (i: number) => Pick<IndicatorBucket, "failed" | "retried">,
  start = "2026-12-03T02:10:00Z",
): PostActionWindow {
  const buckets = Array.from({ length: 6 }, (_, i) => ({
    start: new Date(Date.parse(start) + i * 60_000).toISOString(),
    end: new Date(Date.parse(start) + (i + 1) * 60_000).toISOString(),
    total: 6000,
    ...perBucket(i),
  }));
  return {
    observedValue,
    buckets,
    metrics: [{ id: "post-1", name: "upstream_cx_overflow", labels: {}, value: metricValue }],
  };
}

describe("safety gate (chain of responsibility)", () => {
  it("A: a recent human change is refused first, naming the person and the age", async () => {
    const r = await run("A");
    const d = gate(r, "git", null);
    expect(d.allowed).toBe(false);
    expect(d.code).toBe("recent_human_change");
    expect(d.detail).toMatch(/farhana\.akter.*\d+m/);
    expect(d.trail.map((s) => s.link)).toEqual(["applicability", "human_recency"]);
  });

  it("A: a named platform engineer's approval lets the Git revert through every link", async () => {
    const d = gate(await run("A"), "git", engineer);
    expect(d.allowed).toBe(true);
    expect(d.trail.map((s) => s.link)).toEqual([
      "applicability",
      "human_recency",
      "emergency",
      "self_heal_ownership",
      "idempotency",
      "blast_radius",
      "autonomy",
      "approval",
    ]);
  });

  it("G: a direct change is refused even when approved, because the self-heal controller would revert it", async () => {
    const r = await run("G");
    const direct = gate(r, "direct", engineer);
    expect(direct.code).toBe("self_heal_conflict");
    expect(direct.detail).toMatch(/mesh-sync/);
    expect(gate(r, "git", engineer).allowed).toBe(true);
  });

  it("M: an old change still needs a human at L1 — autonomy, not recency, holds it", async () => {
    const r = await run("M");
    expect(r.attribution.outcome).toBe("attributed");
    expect(rollback(r.plan).holds.map((h) => h.kind)).toEqual(["autonomy"]);
    expect(rollback(r.plan).requiresApproval).toBe(true); // the plan says what the gate enforces
    const d = gate(r, "git", null);
    expect(d.code).toBe("approval_required");
    expect(d.detail).toMatch(/autonomy L1/);
  });
});

describe("approval role is enforced by the gate itself (CP3-R)", () => {
  it("an approval from a role that is not the approver does not pass", async () => {
    const r = await run("A");
    const owner: Approval = { ...engineer, actor: { id: "so", role: "service-owner" } };
    const d = gate(r, "git", owner);
    expect(d.allowed).toBe(false);
    expect(d.code).toBe("recent_human_change"); // the first link that needs a qualified human refuses
    const manager: Approval = { ...engineer, actor: { id: "em", role: "engineering-manager" } };
    expect(gate(r, "git", manager).allowed).toBe(true);
  });
});

describe("human recency counts the latest human touch (#49)", () => {
  // M's change was committed 47m before evaluation: outside the 30m window on commit time alone.
  async function withChange(over: Record<string, string | null>) {
    const r = await run("M");
    const cause = r.attribution.cause!;
    const attribution = { ...r.attribution, cause: { ...cause, change: { ...cause.change, ...over } } };
    return rollback(planRecovery(attribution, r.assessment, r.set, r.cfg)).holds;
  }

  it("an old commit merged by a human 5m ago is held, naming the merger", async () => {
    const holds = await withChange({
      mergedAt: "2026-12-03T02:00:00+06:00",
      syncedAt: null,
      merger: "rumana.islam",
    });
    const recency = holds.find((h) => h.kind === "human_recency")!;
    expect(recency.detail).toContain("rumana.islam merged it 5m");
    expect(recency.detail).toMatch(/committed it 47m/);
  });

  it("a bot commit merged by a human still counts the human merge", async () => {
    const holds = await withChange({
      author: "renovate[bot]",
      mergedAt: "2026-12-03T01:55:00+06:00",
      syncedAt: "2026-12-03T01:56:00+06:00",
      merger: "rumana.islam",
    });
    const recency = holds.find((h) => h.kind === "human_recency")!;
    expect(recency.detail).not.toContain("renovate");
    expect(recency.detail).toContain("synced 9m");
  });

  it("a human change synced long after the window is held from the sync", async () => {
    const holds = await withChange({ syncedAt: "2026-12-03T02:01:00+06:00" });
    expect(holds.map((h) => h.kind)).toContain("human_recency");
  });

  it("commit and merge outside the window with no later sync are not held", async () => {
    const holds = await withChange({});
    expect(holds.map((h) => h.kind)).not.toContain("human_recency");
  });
});

describe("split verification (R6, R12)", () => {
  it("recovered: value reverted, mechanism gone, indicator met for the whole hold period", async () => {
    const r = await run("A");
    const v = verifyRecovery(
      r.attribution,
      window("200", 0, () => ({ failed: 0, retried: 0 })),
      0.999,
      r.cfg,
    );
    expect(v.outcome).toBe("recovered");
    expect(v.causeRemoved.value).toBe(true);
    expect(v.symptomResolved.heldSeconds).toBeGreaterThanOrEqual(r.cfg.verification.holdPeriodSeconds);
  });

  it("a recovery that does not hold for the hold period is not verified", async () => {
    const r = await run("A");
    const late = window("200", 0, (i) => ({ failed: i < 3 ? 600 : 0, retried: 0 }));
    const v = verifyRecovery(r.attribution, late, 0.999, r.cfg);
    expect(v.outcome).toBe("symptom_persists");
    expect(v.symptomResolved.heldSeconds).toBe(180);
  });

  it("M: cause removed, symptom persists → re-plan sheds load (held), never repeats the rollback", async () => {
    const r = await run("M");
    const storm = window("200", 0, () => ({ failed: 720, retried: 1440 }));
    const v = verifyRecovery(r.attribution, storm, 0.999, r.cfg);
    expect(v.outcome).toBe("symptom_persists");
    expect(v.statement).toMatch(/^Cause removed, symptom persists/);
    const next = planRecovery(r.attribution, r.assessment, r.set, r.cfg, v);
    expect(next.recommended).toBe("circuit_break");
    expect(rollback(next).applicable).toBe(false);
    const shed = next.actions.find((a) => a.level === "circuit_break")!;
    expect(shed.requiresApproval).toBe(true);
    expect(shed.holds.map((h) => h.kind)).toEqual(["drops_traffic", "autonomy"]);

    const l3 = { ...r.cfg, autonomy: { defaultLevel: "L3" as const, l3Allowlist: ["circuit_break"] } };
    const atL3 = planRecovery(r.attribution, r.assessment, r.set, l3, v);
    const shedL3 = atL3.actions.find((a) => a.level === "circuit_break")!;
    expect(shedL3.holds.map((h) => h.kind)).toEqual(["drops_traffic"]); // still held: it drops traffic
  });

  it("a remediation that did not remove the cause escalates instead of looping", async () => {
    const r = await run("A");
    const v = verifyRecovery(
      r.attribution,
      window("20", 2575, () => ({ failed: 852, retried: 0 })),
      0.999,
      r.cfg,
    );
    expect(v.outcome).toBe("cause_not_removed");
    expect(planRecovery(r.attribution, r.assessment, r.set, r.cfg, v).recommended).toBe("escalate");
  });

  it("budget consumed is the incident's failures over the whole SLO window's budget", () => {
    const b = budgetConsumed({
      failed: 4260,
      total: 30000,
      observedSeconds: 300,
      objective: 0.999,
      windowDays: 30,
    });
    expect(b.allowedInWindow).toBe(259200);
    expect(b.fraction).toBeCloseTo(4260 / 259200, 6);
  });
});
