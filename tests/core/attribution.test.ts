import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadCompactFixture } from "../../src/adapters/fixture/compact-loader.js";
import { RulesReasoning } from "../../src/adapters/reasoning/rules.js";
import {
  RECOVERY_LADDER,
  assess,
  attribute,
  planRecovery,
  type ObservationSet,
} from "../../src/core/index.js";
import { config, scenario } from "./helpers.js";

const rules = new RulesReasoning();
async function run(set: ObservationSet) {
  const cfg = config();
  const assessment = assess(set, cfg);
  const attribution = attribute(set, assessment, await rules.classifyLogs(set.logs), cfg);
  return { attribution, plan: planRecovery(attribution, assessment, set, cfg) };
}
const revisionFor = (set: ObservationSet, field: string) =>
  set.revisions.find((r) => r.field.includes(field))!;

describe("attribution by mechanism (R2)", () => {
  it("A: names the object, field, old → new and commit, citing metric, log and span", async () => {
    const set = await scenario("A");
    const { attribution: a } = await run(set);
    const expected = revisionFor(set, "tcp.maxConnections");
    expect(a.outcome).toBe("attributed");
    expect(a.wording).toBe("caused by");
    expect(a.failureMode).toBe("pool_overflow");
    expect(a.cause).toMatchObject({
      objectKind: "DestinationRule",
      objectName: "ledger-service",
      field: "trafficPolicy.connectionPool.tcp.maxConnections",
      previousValue: "200",
      currentValue: "20",
    });
    expect(a.cause!.change.commitSha).toBe(expected.commitSha);
    expect(a.distinguishingMetric).toBe("upstream_cx_overflow");
    expect(a.leadingIndicator).toBe("upstream_rq_pending_overflow");
    for (const kind of ["metric", "log", "span"] as const)
      expect(a.evidence.some((e) => e.kind === kind)).toBe(true);
  });

  it("A: rules out the timeout change and 'the upstream is down', and keeps the same-commit field as related", async () => {
    const { attribution: a } = await run(await scenario("A"));
    expect(a.ruledOut.length).toBeGreaterThan(0);
    expect(a.ruledOut.some((o) => o.alternative.includes("timeout") && o.reason.includes("UT"))).toBe(true);
    expect(
      a.ruledOut.some((o) => o.alternative.endsWith("is down") && o.reason.includes("replicas_ready = 8")),
    ).toBe(true);
    expect(a.related.map((c) => c.field)).toEqual([
      "trafficPolicy.connectionPool.http.http1MaxPendingRequests",
    ]);
  });

  it("records commit, merge and sync times separately", async () => {
    const { attribution: a } = await run(await scenario("A"));
    const c = a.cause!.change;
    expect(new Set([c.committedAt, c.mergedAt, c.syncedAt]).size).toBe(3);
    expect(c.author).not.toBe(c.merger);
  });

  it("H: tells host ejection (UH) apart from pool overflow and names the route change", async () => {
    const { attribution: a } = await run(await scenario("H"));
    expect(a.failureMode).toBe("host_ejection");
    expect(a.cause?.field).toContain("destination.host");
    expect(a.distinguishingMetric).toBe("envoy_cluster_membership_healthy");
  });

  it("declines when no mechanism points at a configuration field, naming the missing evidence", async () => {
    for (const id of ["B", "D", "E"]) {
      const { attribution: a } = await run(await scenario(id));
      expect(a.outcome, id).toBe("declined");
      expect(a.cause, id).toBeNull();
      expect(a.missingEvidence.length, id).toBeGreaterThan(0);
      expect(a.statement, id).toMatch(/declined/i);
    }
  });

  it("E: the declined statement names the crashing pod, not the service, as what was seen", async () => {
    const set = await scenario("E");
    const { attribution: a } = await run(set);
    expect(a.statement).toContain("CrashLoopBackOff");
    expect(a.cause).toBeNull();
  });

  it("says 'correlated with' and asks for review when a log line is missing", async () => {
    const set = await scenario("A");
    const { attribution: a } = await run({ ...set, logs: [] });
    expect(a.outcome).toBe("needs_review");
    expect(a.wording).toBe("correlated with");
    expect(a.missingEvidence.join(" ")).toMatch(/log line/);
  });

  it("does not attribute a change that took effect after the window", async () => {
    const set = await scenario("A");
    const late = set.revisions.map((r) => ({ ...r, syncedAt: "2030-01-01T00:00:00.000Z" }));
    const { attribution: a } = await run({ ...set, revisions: late });
    expect(a.outcome).toBe("declined");
    expect(a.missingEvidence.join(" ")).toMatch(/took effect before/);
  });
});

describe("recovery ladder plan (R4)", () => {
  it("lists every ladder level in order, each classified, and never starts with a restart", async () => {
    const { plan } = await run(await scenario("A"));
    expect(plan.actions.map((a) => a.level)).toEqual([...RECOVERY_LADDER]);
    for (const a of plan.actions) {
      expect(a.idempotencyClass).toMatch(/idempotent|irreversible/);
      expect(a.reversibility.how.length).toBeGreaterThan(0);
      expect(a.blastRadius.scope.length).toBeGreaterThan(0);
    }
    expect(plan.actions.some((a) => /restart/i.test(a.description))).toBe(false);
  });

  it("A: recommends the rollback but holds it — a human made the change minutes ago", async () => {
    const { plan } = await run(await scenario("A"));
    const rollback = plan.actions.find((a) => a.level === "roll_back")!;
    expect(plan.recommended).toBe("roll_back");
    expect(rollback.desiredValue).toBe("200");
    expect(rollback.requiresApproval).toBe(true);
    expect(rollback.holds.map((h) => h.kind)).toContain("human_recency");
    expect(plan.autoEligible).toBe(false);
  });

  it("F: holds the rollback, naming the human, the 22-minute age and the emergency marker", async () => {
    const set = await scenario("F");
    const { plan } = await run(set);
    const rollback = plan.actions.find((a) => a.level === "roll_back")!;
    const author = revisionFor(set, "maxConnections").author;
    expect(rollback.holds.map((h) => h.kind)).toEqual(["human_recency", "emergency_change", "autonomy"]);
    expect(rollback.holds[0]!.detail).toContain(author);
    expect(rollback.holds[0]!.detail).toContain("22m");
    expect(rollback.approverRole).toBe("platform-engineer");
  });

  it("G: holds the rollback because a self-healing controller owns the path", async () => {
    const { plan } = await run(await scenario("G"));
    const rollback = plan.actions.find((a) => a.level === "roll_back")!;
    expect(rollback.holds.map((h) => h.kind)).toContain("self_heal_conflict");
    expect(rollback.holds.find((h) => h.kind === "self_heal_conflict")!.detail).toMatch(/mesh-sync/);
  });

  it("H: escalates because the previous revision is unhealthy too", async () => {
    const { plan } = await run(await scenario("H"));
    expect(plan.recommended).toBe("escalate");
    expect(plan.actions.find((a) => a.level === "roll_back")!.notApplicableReason).toMatch(/also unhealthy/);
  });

  it("a non-idempotent action is held with the reason", async () => {
    const { plan } = await run(await scenario("E"));
    const quarantine = plan.actions.find((a) => a.level === "quarantine")!;
    expect(quarantine.applicable).toBe(true);
    expect(quarantine.holds.map((h) => h.kind)).toContain("non_idempotent");
  });
});

describe("anti-hardcoding", () => {
  it("a fixture regenerated with seed 7 attributes the same mechanism to its own commit", async () => {
    const out = mkdtempSync(join(tmpdir(), "chabagan-attr-"));
    execFileSync(process.execPath, [
      "--import",
      "tsx",
      "tools/make-fixtures.ts",
      "--seed",
      "7",
      "--out",
      out,
    ]);
    const file = ["corrected/scenario-A.compact.json", "scenario-A.compact.json"]
      .map((f) => join(out, f))
      .find((f) => existsSync(f))!;
    const reseeded = await loadCompactFixture(file);
    const { attribution: a } = await run(reseeded);
    expect(a.outcome).toBe("attributed");
    expect(a.cause!.field).toContain("tcp.maxConnections");
    expect(a.cause!.change.commitSha).toBe(revisionFor(reseeded, "tcp.maxConnections").commitSha);
  }, 60_000);
});

describe("#50: same-field revisions ordered by effective time", () => {
  it("the later revision is the operative value and the earlier one is a rival", async () => {
    const { loadCompactFixture } = await import("../../src/adapters/fixture/compact-loader.js");
    const { loadConfig } = await import("../../src/adapters/config/yaml-config.js");
    const core = await import("../../src/core/index.js");
    const cfg = loadConfig("config/platform.yaml");
    const set = await loadCompactFixture("fixtures/corrected/scenario-A.compact.json");
    const base = core.attribute(
      set,
      core.assess(set, cfg),
      { mode: "pool_overflow", citedIds: set.logs.map((l) => l.id), rationale: "UO" },
      cfg,
    );
    const cause = base.cause!;
    const orig = set.revisions.find((r) => r.id === cause.change.revisionId)!;
    const later = {
      ...orig,
      id: `${orig.id}-b`,
      commitSha: "f".repeat(7),
      previousValue: orig.currentValue,
      currentValue: String(Number(orig.currentValue) - 1),
      committedAt: new Date(Date.parse(orig.committedAt) + 60_000).toISOString(),
      syncedAt: orig.syncedAt ? new Date(Date.parse(orig.syncedAt) + 60_000).toISOString() : null,
      mergedAt: orig.mergedAt ? new Date(Date.parse(orig.mergedAt) + 60_000).toISOString() : null,
    };
    const twice = { ...set, revisions: [later, ...set.revisions].reverse() };
    const a = core.attribute(
      twice,
      core.assess(twice, cfg),
      { mode: "pool_overflow", citedIds: set.logs.map((l) => l.id), rationale: "UO" },
      cfg,
    );
    expect(a.cause?.change.revisionId).toBe(later.id);
    expect(a.outcome).toBe("needs_review");
    expect(a.missingEvidence.join(" ")).toMatch(/revised more than once/);
  });
});
