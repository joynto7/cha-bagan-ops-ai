import { describe, expect, it } from "vitest";
import { InvalidTransitionError } from "../../src/core/index.js";
import {
  ExecuteIncident,
  ForbiddenError,
  SafetyRefusalError,
  VerificationRequiredError,
  drainOutbox,
} from "../../src/app/execute.js";
import { harness, sre } from "./harness.js";

const engineer = { id: "pe-demo", role: "platform-engineer" as const };
const agent = { id: "agent", role: "agent" as const };
type H = ReturnType<typeof harness>;

async function planned(id: string, faults = "") {
  const h = harness(faults);
  const { incident } = await h.service.replay(id, "corrected", sre);
  await h.decide.review(incident!.id, sre, { decision: "confirm" });
  const p = await h.decide.plan(incident!.id, sre);
  return { h, incident: p };
}
const action = (i: Awaited<ReturnType<typeof planned>>["incident"], level: string) => {
  const a = i.plan!.actions.find((x) => x.level === level)!;
  return { planId: i.plan!.id, actionId: a.id, approverRole: a.approverRole };
};
const run = (h: H) => drainOutbox(h.incidents, h.execute);
const types = async (h: H, id: string) => (await h.audit.history(id)).map((e) => e.type);

describe("execute → verify → close", () => {
  it("A: approved revert runs the saga, verifies cause and symptom, closes with the budget", async () => {
    const { h, incident } = await planned("A");
    const a = action(incident, "roll_back");
    const res = await h.execute.requestAction(
      incident.id,
      { ...a, idempotencyKey: "a-1", approve: true, note: "revert the pool cut" },
      engineer,
    );
    expect(res.incident.status).toBe("EXECUTING");
    expect(res.action.gate.trail.every((s) => s.verdict === "pass")).toBe(true);

    expect(await run(h)).toBe(2); // execute, then verify
    const after = (await h.incidents.get(incident.id))!;
    expect(after.status).toBe("VERIFYING");
    const v = after.execution!.verifications[0]!;
    expect(v.outcome).toBe("recovered");
    expect(v.causeRemoved.value).toBe(true);
    expect(v.symptomResolved.value).toBe(true);
    expect(after.execution!.actions[0]!.outcome!.steps.map((s) => s.name)).toContain("sync_confirmed");

    const closed = await h.execute.close(incident.id, sre, "recovered and held");
    expect(closed.status).toBe("RESOLVED");
    expect(closed.execution!.closure!.budget.fraction).toBeGreaterThan(0);
    const history = await types(h, incident.id);
    expect(history).toEqual(
      expect.arrayContaining(["action_executed", "recovery_verified", "incident_resolved"]),
    );
    const executed = (await h.audit.history(incident.id)).find((e) => e.type === "action_executed")!;
    expect(executed.note).toContain("approved by pe-demo");
  });

  it("a replayed idempotency key returns the original outcome and records action_replayed", async () => {
    const { h, incident } = await planned("A");
    const req = { ...action(incident, "roll_back"), idempotencyKey: "a-dup", approve: true };
    const first = await h.execute.requestAction(incident.id, req, engineer);
    await run(h);
    const again = await h.execute.requestAction(incident.id, req, engineer);
    expect(again.replayed).toBe(true);
    expect(again.action.id).toBe(first.action.id);
    expect((await types(h, incident.id)).filter((t) => t === "action_executed")).toHaveLength(1);
    expect(await types(h, incident.id)).toContain("action_replayed");
  });

  it("A: the agent cannot run the revert of a recent human change without approval (recorded)", async () => {
    const { h, incident } = await planned("A");
    const req = { ...action(incident, "roll_back"), idempotencyKey: "a-agent", approve: false };
    const err = await h.execute.requestAction(incident.id, req, agent).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SafetyRefusalError);
    expect((err as SafetyRefusalError).decision.code).toBe("recent_human_change");
    expect(await types(h, incident.id)).toContain("action_refused");
    expect((await h.incidents.get(incident.id))!.status).toBe("AWAITING_APPROVAL");
  });

  it("an agent or a wrong role cannot approve", async () => {
    const { h, incident } = await planned("A");
    const req = { ...action(incident, "roll_back"), idempotencyKey: "a-x", approve: true };
    await expect(h.execute.requestAction(incident.id, req, agent)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("F: the refusal names the human author and how recent the change is", async () => {
    const { h, incident } = await planned("F");
    const req = { ...action(incident, "roll_back"), idempotencyKey: "f-1", approve: false };
    const err = (await h.execute
      .requestAction(incident.id, req, sre)
      .catch((e: unknown) => e)) as SafetyRefusalError;
    expect(err.decision.code).toBe("recent_human_change");
    expect(err.message).toContain(incident.attribution!.cause!.change.author);
    expect(err.message).toMatch(/22m/);
  });

  it("G: a direct change to a self-healed object is refused; the Git revert sticks", async () => {
    const { h, incident } = await planned("G");
    const a = action(incident, "roll_back");
    const direct = await h.execute
      .requestAction(incident.id, { ...a, idempotencyKey: "g-d", approve: true, channel: "direct" }, engineer)
      .catch((e: unknown) => e);
    expect((direct as SafetyRefusalError).decision.code).toBe("self_heal_conflict");
    await h.execute.requestAction(incident.id, { ...a, idempotencyKey: "g-git", approve: true }, engineer);
    await run(h);
    expect((await h.incidents.get(incident.id))!.execution!.verifications[0]!.outcome).toBe("recovered");
  });

  it("a failing saga step is compensated and the incident escalates with the steps", async () => {
    const { h, incident } = await planned("A", "corrected/A=ci");
    const req = { ...action(incident, "roll_back"), idempotencyKey: "a-ci", approve: true };
    await h.execute.requestAction(incident.id, req, engineer);
    await run(h);
    const after = (await h.incidents.get(incident.id))!;
    expect(after.status).toBe("ESCALATED");
    const esc = (await h.audit.history(incident.id)).find((e) => e.type === "incident_escalated")!;
    expect(JSON.stringify(esc.after)).toMatch(/ci:failed/);
  });

  it("H: the previous host is broken too — the revert is refused as not applicable, plan escalates", async () => {
    const { h, incident } = await planned("H");
    expect(incident.status).toBe("ESCALATED");
    expect(incident.plan!.recommended).toBe("escalate");
    const req = { ...action(incident, "roll_back"), idempotencyKey: "h-1", approve: true };
    const err = (await h.execute
      .requestAction(incident.id, req, sre)
      .catch((e: unknown) => e)) as SafetyRefusalError;
    expect(err.decision.code).toBe("not_applicable");
    expect(err.message).toMatch(/also unhealthy/);
    expect(await types(h, incident.id)).toContain("action_refused");
  });

  it("M: cause removed but symptom persists → re-plan to shed load (held), then recovered", async () => {
    const { h, incident } = await planned("M");
    expect(incident.status).toBe("AWAITING_APPROVAL"); // L1: the plan holds what the gate would refuse
    await h.execute.requestAction(
      incident.id,
      { ...action(incident, "roll_back"), idempotencyKey: "m-1", approve: true },
      engineer,
    );
    await run(h);
    const replanned = (await h.incidents.get(incident.id))!;
    const v = replanned.execution!.verifications[0]!;
    expect(v.outcome).toBe("symptom_persists");
    expect(v.causeRemoved.value).toBe(true);
    expect(replanned.status).toBe("AWAITING_APPROVAL");
    expect(replanned.plan!.recommended).toBe("circuit_break");
    const shed = replanned.plan!.actions.find((a) => a.level === "circuit_break")!;
    expect(shed.holds.map((x) => x.kind)).toContain("drops_traffic");
    expect(replanned.plan!.actions.find((a) => a.level === "roll_back")!.applicable).toBe(false);

    await h.execute.requestAction(
      incident.id,
      { ...action(replanned, "circuit_break"), idempotencyKey: "m-2", approve: true },
      sre,
    );
    await run(h);
    const done = (await h.incidents.get(incident.id))!;
    expect(done.execution!.verifications.map((x) => x.outcome)).toEqual(["symptom_persists", "recovered"]);
    expect(done.status).toBe("VERIFYING");
  });

  it("closure without a recorded verification is refused and recorded", async () => {
    const { h, incident } = await planned("A");
    await expect(h.execute.close(incident.id, sre, "done?")).rejects.toBeInstanceOf(
      VerificationRequiredError,
    );
    expect(await types(h, incident.id)).toContain("action_refused");
  });

  it("a resolved incident cannot be closed again", async () => {
    const { h, incident } = await planned("A");
    await h.execute.requestAction(
      incident.id,
      { ...action(incident, "roll_back"), idempotencyKey: "a-r", approve: true },
      engineer,
    );
    await run(h);
    await h.execute.close(incident.id, sre, "ok");
    await expect(h.execute.close(incident.id, sre, "again")).rejects.toBeInstanceOf(InvalidTransitionError);
  });

  it("CP3-R: a key replays its original outcome even after a re-plan replaced its plan", async () => {
    const { h, incident } = await planned("M");
    const req = { ...action(incident, "roll_back"), idempotencyKey: "m-replan", approve: true };
    const first = await h.execute.requestAction(incident.id, req, engineer);
    await run(h); // verify → symptom_persists → new plan
    expect((await h.incidents.get(incident.id))!.plan!.id).not.toBe(req.planId);
    const again = await h.execute.requestAction(incident.id, req, engineer);
    expect(again.replayed).toBe(true);
    expect(again.action.id).toBe(first.action.id);
  });

  it("CP3-R: concurrent requests with different keys — one runs, the others are refused and recorded", async () => {
    const { h, incident } = await planned("A");
    const a = action(incident, "roll_back");
    const results = await Promise.allSettled(
      ["k-1", "k-2", "k-3"].map((k) =>
        h.execute.requestAction(incident.id, { ...a, idempotencyKey: k, approve: true }, engineer),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((r) => r.status === "rejected");
    expect(rejected.every((r) => r.reason instanceof InvalidTransitionError)).toBe(true);
    expect((await h.incidents.get(incident.id))!.execution!.actions).toHaveLength(1);
    expect((await types(h, incident.id)).filter((t) => t === "action_refused")).toHaveLength(2);
  });

  it("CP3-R: the same key sent concurrently applies once and the rest are replays", async () => {
    const { h, incident } = await planned("A");
    const req = { ...action(incident, "roll_back"), idempotencyKey: "same", approve: true };
    const results = await Promise.all(
      [1, 2, 3].map(() => h.execute.requestAction(incident.id, req, engineer)),
    );
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(new Set(results.map((r) => r.action.id)).size).toBe(1);
  });

  it("CP3-R: approving an action that cannot run is not_applicable, not 403", async () => {
    const { h, incident } = await planned("H");
    const req = { ...action(incident, "roll_back"), idempotencyKey: "h-pe", approve: true };
    const err = (await h.execute
      .requestAction(incident.id, req, engineer)
      .catch((e: unknown) => e)) as SafetyRefusalError;
    expect(err).toBeInstanceOf(SafetyRefusalError);
    expect(err.decision.code).toBe("not_applicable");
  });

  it("CP3-R: a remediation that throws escalates instead of stranding the incident", async () => {
    const { h, incident } = await planned("A");
    const broken = new ExecuteIncident({
      ...h,
      remediation: {
        execute: async () => {
          throw new Error("cluster unreachable");
        },
        compensate: async () => {
          throw new Error("unused");
        },
        observeAfter: async () => {
          throw new Error("unused");
        },
      },
    });
    await broken.requestAction(
      incident.id,
      { ...action(incident, "roll_back"), idempotencyKey: "a-down", approve: true },
      engineer,
    );
    await drainOutbox(h.incidents, broken);
    expect((await h.incidents.get(incident.id))!.status).toBe("ESCALATED");
    const esc = (await h.audit.history(incident.id)).find((e) => e.type === "incident_escalated")!;
    expect(esc.note).toMatch(/cluster unreachable/);
  });

  it("CP3-R: the worker passes the planned idempotency class to the remediation", async () => {
    const { h, incident } = await planned("A");
    const res = await h.execute.requestAction(
      incident.id,
      { ...action(incident, "roll_back"), idempotencyKey: "a-class", approve: true },
      engineer,
    );
    const planned_ = incident.plan!.actions.find((x) => x.level === "roll_back")!;
    expect(res.action.idempotencyClass).toBe(planned_.idempotencyClass);
  });

  it("CP4: an approver's edit runs and is stored as a correction; an unapproved edit is refused", async () => {
    const { h, incident } = await planned("A");
    const a = action(incident, "roll_back");
    const r = await h.execute.requestAction(
      incident.id,
      { ...a, idempotencyKey: "edit-1", approve: true, edit: { desiredValue: "150", reason: "two steps" } },
      engineer,
    );
    expect(r.action.desiredValue).toBe("150");
    expect(r.action.edit).toMatchObject({ to: "150", reason: "two steps", by: engineer });
    expect((await h.audit.history(incident.id)).some((e) => /plan edited by pe-demo/.test(e.note))).toBe(
      true,
    );
    await expect(
      h.execute.requestAction(
        incident.id,
        { ...a, idempotencyKey: "edit-2", approve: false, edit: { desiredValue: "1", reason: "x" } },
        engineer,
      ),
    ).rejects.toThrow(/approved/);
  });
});
