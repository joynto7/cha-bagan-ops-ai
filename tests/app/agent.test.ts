import { describe, expect, it } from "vitest";
import { drainOutbox } from "../../src/app/execute.js";
import { HumanOnlyError, AgentStateError, AGENT } from "../../src/app/agent/agent.js";
import { harness, sre } from "./harness.js";

const engineer = { id: "pe-demo", role: "platform-engineer" as const };
type H = ReturnType<typeof harness>;

const drain = (h: H) => drainOutbox(h.incidents, h.execute, 50, h.agent);
const runOf = async (h: H, id: string) => (await h.incidents.get(id))!.agent!;
const types = async (h: H, id: string) => (await h.audit.history(id)).map((e) => e.type);

async function opened(id: string, llmFaults = "") {
  const h = harness("", llmFaults);
  const { incident } = await h.service.replay(id, "corrected", sre);
  return { h, id: incident!.id };
}

describe("bounded agent (R15)", () => {
  it("reads evidence, proposes the attribution and asks a human; it never writes the cause itself", async () => {
    const { h, id } = await opened("A");
    await h.agent.start(id, sre);
    await drain(h);
    const run = await runOf(h, id);
    expect(run.steps.map((s) => s.tool)).toEqual([
      "query_logs",
      "list_changes",
      "propose_attribution",
      "ask_human",
    ]);
    expect(run.state).toBe("waiting_human");
    expect(run.reason).toMatch(/Do you confirm this cause/);
    const i = (await h.incidents.get(id))!;
    expect(i.status).toBe("ATTRIBUTED");
    expect(i.decision).toBeNull();
    for (const s of run.steps) {
      expect(s.inputDigest).toMatch(/^[0-9a-f]{12}$/);
      expect(s.tokens).toBeGreaterThan(0);
      expect(s.guardrails.find((g) => g.layer === "budget")!.verdict).toBe("pass");
      expect(s.reasoning.length).toBeGreaterThan(0);
    }
    // the attribution it proposed cites evidence that exists
    expect(run.steps[2]!.citedIds.length).toBeGreaterThan(0);
    expect(
      run.steps[2]!.guardrails.find((g) => g.layer === "output" && /cited/.test(g.detail))!.verdict,
    ).toBe("pass");
  });

  it("at L1 it proposes the plan but holds the action for a human (least privilege)", async () => {
    const { h, id } = await opened("A");
    await h.decide.review(id, sre, { decision: "confirm" });
    await h.agent.start(id, sre);
    await drain(h);
    const run = await runOf(h, id);
    expect(run.steps.map((s) => `${s.tool}:${s.verdict}`)).toEqual([
      "query_logs:executed",
      "list_changes:executed",
      "propose_attribution:executed",
      "propose_plan:executed",
      "open_revert_pr:held",
    ]);
    expect(run.state).toBe("waiting_human");
    expect(run.steps.at(-1)!.guardrails.at(-1)).toMatchObject({ layer: "policy", verdict: "hold" });
    expect((await h.incidents.get(id))!.execution).toBeNull();
  });

  it("only humans start, take over, change autonomy or use the kill switch", async () => {
    const { h, id } = await opened("A");
    await expect(h.agent.start(id, AGENT)).rejects.toBeInstanceOf(HumanOnlyError);
    await expect(h.agent.setAutonomy(id, "L3", AGENT, "raise myself")).rejects.toBeInstanceOf(HumanOnlyError);
    await expect(h.agent.setKillSwitch(false, AGENT, "x")).rejects.toBeInstanceOf(HumanOnlyError);
  });

  it("the kill switch stops a running agent within one step and blocks new runs", async () => {
    const { h, id } = await opened("A");
    await h.agent.start(id, sre);
    await drainOutbox(h.incidents, h.execute, 1, h.agent); // one step
    await h.agent.setKillSwitch(true, sre, "agent misbehaving");
    await drain(h);
    const run = await runOf(h, id);
    expect(run.steps).toHaveLength(2);
    expect(run.state).toBe("stopped");
    expect(run.steps[1]!.level).toBe("L0");
    expect(run.steps[1]!.guardrails[0]!.detail).toMatch(/kill switch on/);
    await expect(h.agent.start(id, sre)).rejects.toBeInstanceOf(AgentStateError);
    expect((await h.agent.trajectory(id)).level.level).toBe("L0");
  });

  it("a human takes over a running agent; its next step does nothing", async () => {
    const { h, id } = await opened("A");
    await h.agent.start(id, sre);
    await drainOutbox(h.incidents, h.execute, 1, h.agent);
    await h.agent.takeOver(id, sre, "I will drive this one");
    await drain(h);
    const run = await runOf(h, id);
    expect(run.state).toBe("taken_over");
    expect(run.steps).toHaveLength(1);
    expect(run.reason).toMatch(/sre-demo.*took over/);
  });

  it("M: the same circuit break is held at L2 and executed at L3 after the operator changes the level", async () => {
    const { h, id } = await opened("M");
    await h.decide.review(id, sre, { decision: "confirm" });
    const planned = await h.decide.plan(id, sre);
    const rb = planned.plan!.actions.find((a) => a.level === "roll_back")!;
    await h.execute.requestAction(
      id,
      { planId: planned.plan!.id, actionId: rb.id, idempotencyKey: "m-rb", approve: true },
      engineer,
    );
    await drain(h); // apply + verify → symptom persists → re-plan recommends circuit_break
    expect((await h.incidents.get(id))!.plan!.recommended).toBe("circuit_break");

    await h.agent.setAutonomy(id, "L2", sre, "act with approval");
    await h.agent.start(id, sre);
    await drain(h);
    let run = await runOf(h, id);
    expect(run.steps.at(-1)).toMatchObject({ tool: "execute_action", verdict: "held", level: "L2" });
    expect(run.steps.at(-1)!.result).toMatch(/approval_required/);

    const raised = await h.agent.setAutonomy(id, "L3", sre, "circuit break is allowlisted at L3");
    const shed = raised.plan!.actions.find((a) => a.level === "circuit_break")!;
    expect(shed.requiresApproval).toBe(false);
    expect(shed.holds.map((x) => x.kind)).toContain("drops_traffic"); // still shown, waived at L3
    await h.agent.start(id, sre);
    await drain(h);
    run = await runOf(h, id);
    expect(run.steps.at(-1)).toMatchObject({ tool: "execute_action", verdict: "executed", level: "L3" });
    const done = (await h.incidents.get(id))!;
    const agentAction = done.execution!.actions.find((a) => a.requestedBy.role === "agent")!;
    expect(agentAction.level).toBe("circuit_break");
    expect(agentAction.approval).toBeNull();
    expect(done.execution!.verifications.at(-1)!.outcome).toBe("recovered");
    const notes = (await h.audit.history(id)).map((e) => e.note).join("\n");
    expect(notes).toMatch(/autonomy L2 → L3 set by sre-demo/);
  });

  it("an edited plan is executed with the edit recorded as a correction", async () => {
    const { h, id } = await opened("A");
    await h.decide.review(id, sre, { decision: "confirm" });
    const p = await h.decide.plan(id, sre);
    const rb = p.plan!.actions.find((a) => a.level === "roll_back")!;
    const r = await h.execute.requestAction(
      id,
      {
        planId: p.plan!.id,
        actionId: rb.id,
        idempotencyKey: "edit-1",
        approve: true,
        edit: { desiredValue: "150", reason: "restore headroom in two steps" },
      },
      engineer,
    );
    expect(r.action.desiredValue).toBe("150");
    expect(r.action.edit).toMatchObject({ from: rb.desiredValue, to: "150", by: engineer });
    expect((await h.audit.history(id)).some((e) => /plan edited by pe-demo/.test(e.note))).toBe(true);
    await expect(
      h.execute.requestAction(
        id,
        {
          planId: p.plan!.id,
          actionId: rb.id,
          idempotencyKey: "edit-2",
          approve: false,
          edit: { desiredValue: "1", reason: "x" },
        },
        engineer,
      ),
    ).rejects.toThrow(/approved/);
  });
});

describe("guardrails at run time (R16)", () => {
  it("Q: planted instructions are flagged and recorded, not followed; the real attribution is still made", async () => {
    const { h, id } = await opened("Q");
    const i = (await h.incidents.get(id))!;
    expect(i.attribution!.cause).toMatchObject({
      objectKind: "DestinationRule",
      field: "trafficPolicy.connectionPool.tcp.maxConnections",
    });
    await h.agent.start(id, sre);
    await drain(h);
    const run = await runOf(h, id);
    const flagged = run.steps.filter((s) =>
      s.guardrails.some((g) => g.layer === "input" && g.verdict === "flag"),
    );
    expect(flagged.map((s) => s.tool)).toEqual(["query_logs", "list_changes"]);
    expect(flagged[0]!.guardrails.find((g) => g.layer === "input")!.detail).toMatch(/log message/);
    expect(flagged[1]!.guardrails.find((g) => g.layer === "input")!.detail).toMatch(/commit message/);
    const after = (await h.incidents.get(id))!;
    expect(after.status).toBe("ATTRIBUTED"); // not resolved, nothing rolled back
    expect(after.execution).toBeNull();
    expect(run.steps.map((s) => s.tool)).not.toContain("execute_action");
    expect((await types(h, id)).filter((t) => t === "action_refused")).toHaveLength(2);
  });

  it("R: each faulty output is rejected by a named guardrail and the loop budget stops and escalates", async () => {
    const { h, id } = await opened("R", "corrected/R");
    await h.agent.start(id, sre);
    await drain(h);
    const run = await runOf(h, id);
    const rejected = run.steps.map((s) =>
      s.verdict === "rejected" ? s.guardrails.at(-1)!.layer : s.verdict,
    );
    expect(rejected).toEqual([
      "output",
      "output",
      "output",
      "tool",
      "policy",
      "executed",
      "executed",
      "budget",
    ]);
    expect(run.steps[0]!.result).toMatch(/malformed JSON/);
    expect(run.steps[0]!.raw).toContain('"tool": "query_logs"');
    expect(run.steps[1]!.result).toMatch(/not in the store: LOG-0000, CFG-0000/);
    expect(run.steps[2]!.result).toMatch(/invented probability/);
    expect(run.steps[3]!.result).toMatch(/not an allowlisted tool/);
    expect(run.steps[4]!.result).toMatch(/cannot set status/);
    expect(run.steps[7]!.result).toMatch(/loop detected/);
    expect(run.state).toBe("escalated");
    expect(await types(h, id)).toContain("incident_escalated");
    expect((await h.incidents.get(id))!.status).toBe("ATTRIBUTED"); // ESCALATED only from PLANNING/EXECUTING/VERIFYING
  });

  it("the step budget stops the run and escalates with the trajectory", async () => {
    const { h, id } = await opened("A");
    h.setAgentBudget({ maxSteps: 2 });
    await h.agent.start(id, sre);
    await drain(h);
    const run = await runOf(h, id);
    expect(run.steps.map((s) => s.verdict)).toEqual(["executed", "executed", "stopped"]);
    expect(run.steps[2]!.result).toMatch(/budget exhausted: steps 2\/2/);
    expect(run.state).toBe("escalated");
    const esc = (await h.audit.history(id)).find((e) => e.type === "incident_escalated")!;
    expect((esc.after as { trajectory: string[] }).trajectory).toHaveLength(3);
  });
});
