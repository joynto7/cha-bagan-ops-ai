import { describe, expect, it } from "vitest";
import { FixedClock } from "../../src/adapters/clock.js";
import { GitOpsRemediation, type SagaFaults } from "../../src/adapters/remediation/gitops-saga.js";
import { SimulatedCluster } from "../../src/adapters/remediation/simulated-cluster.js";
import type { Approval } from "../../src/core/index.js";
import type { RemediationCommand } from "../../src/ports/remediation.js";

const approval: Approval = {
  actor: { id: "pe-demo", role: "platform-engineer" },
  at: "2026-12-03T02:06:00Z",
  note: "ok",
};
const POOL = {
  target: "DestinationRule/ledger-service",
  field: "trafficPolicy.connectionPool.tcp.maxConnections",
  desiredValue: "200",
};
const make = (faults: SagaFaults = {}) => {
  const cluster = new SimulatedCluster("fixtures", new FixedClock(new Date("2026-12-03T02:06:00Z")), 30);
  return new GitOpsRemediation(cluster, faults);
};
const cmd = (environment: string, over: Partial<RemediationCommand> = {}): RemediationCommand => ({
  idempotencyKey: `${environment}-rollback`,
  incidentId: "INC-test",
  environment,
  action: "roll_back",
  ...POOL,
  idempotencyClass: "idempotent",
  channel: "git",
  approval,
  dryRun: false,
  ...over,
});
const observe = (r: GitOpsRemediation, env: string) => r.observeAfter(env, POOL.target, POOL.field, 300, 60);

describe("GitOps revert saga over the simulated cluster", () => {
  it("A: runs every saga step, the value is restored and the fault stops", async () => {
    const r = make();
    const out = await r.execute(cmd("corrected/A"));
    expect(out.applied).toBe(true);
    expect(out.steps.map((s) => s.name)).toEqual([
      "revert_commit",
      "pull_request",
      "approval",
      "ci",
      "merge",
      "sync_confirmed",
    ]);
    const w = await observe(r, "corrected/A");
    expect(w.observedValue).toBe("200");
    expect(w.buckets).toHaveLength(5);
    expect(w.buckets.every((b) => b.failed === 0)).toBe(true);
    expect(w.metrics[0]!.value).toBe(0);
  });

  it("the same idempotency key twice applies once and reports the replay", async () => {
    const r = make();
    const first = await r.execute(cmd("corrected/A"));
    const second = await r.execute(cmd("corrected/A"));
    expect(second.replayed).toBe(true);
    expect(second.steps).toEqual(first.steps);
    expect((await observe(r, "corrected/A")).observedValue).toBe("200");
  });

  it("without a human approval the saga stops and compensates what it opened", async () => {
    const r = make();
    const out = await r.execute(cmd("corrected/A", { approval: null }));
    expect(out.applied).toBe(false);
    expect(out.steps.filter((s) => s.status === "compensated").map((s) => s.name)).toEqual([
      "pull_request",
      "revert_commit",
    ]);
    expect((await observe(r, "corrected/A")).observedValue).toBe("20");
  });

  it("an injected self-heal revert undoes the synced change and fails the saga (14B alert 3)", async () => {
    const r = make({ "corrected/A": "self_heal" });
    const out = await r.execute(cmd("corrected/A"));
    expect(out.applied).toBe(false);
    expect(out.steps.find((s) => s.name === "self_heal")).toMatchObject({ status: "failed" });
    expect((await observe(r, "corrected/A")).observedValue).toBe("20");
  });

  it("an injected CI failure is compensated in reverse order", async () => {
    const out = await make({ "corrected/A": "ci" }).execute(cmd("corrected/A"));
    expect(out.detail).toMatch(/saga stopped at ci/);
    expect(out.steps.at(-1)).toMatchObject({ name: "revert_commit", status: "compensated" });
  });

  it("G: a direct change is reverted by the self-heal controller; the Git path sticks", async () => {
    const r = make();
    const direct = await r.execute(cmd("corrected/G", { channel: "direct", idempotencyKey: "g-direct" }));
    expect(direct.applied).toBe(false);
    expect(direct.steps.at(-1)!.detail).toMatch(/mesh-sync.*self-heal.*reverted/);
    expect((await observe(r, "corrected/G")).observedValue).toBe("20");
    expect((await r.execute(cmd("corrected/G"))).applied).toBe(true);
  });

  it("H: rolling back to the previous host does not stop the fault (it is broken too)", async () => {
    const r = make();
    await r.execute(
      cmd("corrected/H", {
        target: "VirtualService/payments-to-ledger",
        field: "http[0].route[0].destination.host",
        desiredValue: "ledger-service-v1",
      }),
    );
    const w = await r.observeAfter("corrected/H", "", null, 300, 60);
    expect(w.observedValue).toBe("ledger-service-v1");
    expect(w.buckets[0]!.failed).toBe(w.buckets[0]!.total);
  });

  it("M: the revert removes the cause but retries keep failing until load is shed", async () => {
    const r = make();
    await r.execute(cmd("corrected/M"));
    const storm = await observe(r, "corrected/M");
    expect(storm.metrics[0]!.value).toBe(0);
    expect(storm.buckets[0]!.failed / storm.buckets[0]!.total).toBeCloseTo(0.12, 2);
    expect(storm.buckets[0]!.retried).toBe(storm.buckets[0]!.failed * 2);
    await r.execute(
      cmd("corrected/M", { action: "circuit_break", idempotencyKey: "m-shed", target: "gateway-edge" }),
    );
    const drained = await observe(r, "corrected/M");
    expect(drained.buckets.every((b) => b.failed === 0)).toBe(true);
    expect(drained.buckets[0]!.total).toBeLessThan(storm.buckets[0]!.total);
  });

  it("an unknown environment is refused, not guessed", async () => {
    await expect(make().execute(cmd("corrected/Z"))).rejects.toThrow(/no simulated system/);
  });
});
