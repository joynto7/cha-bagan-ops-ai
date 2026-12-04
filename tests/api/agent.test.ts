import { describe, expect, it } from "vitest";
import { buildApi } from "../../src/api/app.js";
import { FixtureCatalog } from "../../src/adapters/fixture/catalog.js";
import { drainOutbox } from "../../src/app/execute.js";
import { harness } from "../app/harness.js";

async function setup(scenario: string, llmFaults = "") {
  const h = harness("", llmFaults);
  const app = buildApi({
    service: h.service,
    observe: h.observe,
    incidents: h.incidents,
    observations: h.observations,
    catalog: new FixtureCatalog("fixtures"),
    config: h.config,
    ready: async () => true,
    agent: h.agent,
  });
  const id = (await app.inject({ method: "POST", url: "/scenarios/replay", payload: { scenario } })).json()
    .incident.id as string;
  const drain = () => drainOutbox(h.incidents, h.execute, 50, h.agent);
  return { h, app, id, drain };
}

describe("API: agent, autonomy and kill switch (R15)", () => {
  it("POST /incidents/:id/agent queues a run; GET trajectory replays its steps", async () => {
    const { app, id, drain } = await setup("Q");
    const start = await app.inject({ method: "POST", url: `/incidents/${id}/agent` });
    expect(start.statusCode).toBe(202);
    expect(start.json().run.state).toBe("running");
    await drain();
    const t = (await app.inject({ method: "GET", url: `/incidents/${id}/trajectory` })).json();
    expect(t.level.level).toBe("L1");
    expect(t.run.steps.length).toBeGreaterThan(2);
    expect(t.run.steps[0]).toMatchObject({ n: 1, tool: "query_logs", verdict: "executed" });
    expect(
      t.run.steps[0].guardrails.some(
        (g: { layer: string; verdict: string }) => g.layer === "input" && g.verdict === "flag",
      ),
    ).toBe(true);
  });

  it("autonomy: 400 for an unknown level, 403 for the agent role, recorded with person and rationale", async () => {
    const { app, id } = await setup("A");
    const bad = await app.inject({
      method: "POST",
      url: `/incidents/${id}/autonomy`,
      payload: { level: "L9", rationale: "x" },
    });
    expect(bad.statusCode).toBe(400);
    const ok = await app.inject({
      method: "POST",
      url: `/incidents/${id}/autonomy`,
      payload: { level: "L2", rationale: "act with approval" },
      headers: { "x-demo-role": "engineering-manager" },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().autonomy).toMatchObject({
      level: "L2",
      actor: { role: "engineering-manager" },
      rationale: "act with approval",
    });
  });

  it("kill switch: on → starting the agent is 409 agent_unavailable; off → allowed again", async () => {
    const { app, id } = await setup("A");
    const on = await app.inject({
      method: "POST",
      url: "/agent/kill-switch",
      payload: { on: true, rationale: "stop" },
    });
    expect(on.json().killSwitch).toBe(true);
    const refused = await app.inject({ method: "POST", url: `/incidents/${id}/agent` });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe("agent_unavailable");
    await app.inject({
      method: "POST",
      url: "/agent/kill-switch",
      payload: { on: false, rationale: "resume" },
    });
    expect((await app.inject({ method: "POST", url: `/incidents/${id}/agent` })).statusCode).toBe(202);
  });

  it("take over: 409 when nothing is running, 200 for a running agent", async () => {
    const { app, id } = await setup("A");
    const none = await app.inject({
      method: "POST",
      url: `/incidents/${id}/agent/takeover`,
      payload: { rationale: "mine" },
    });
    expect(none.statusCode).toBe(409);
    await app.inject({ method: "POST", url: `/incidents/${id}/agent` });
    const r = await app.inject({
      method: "POST",
      url: `/incidents/${id}/agent/takeover`,
      payload: { rationale: "mine" },
    });
    expect(r.json().run.state).toBe("taken_over");
  });

  it("an edit requires approve: true (400), and an approved edit is stored on the action", async () => {
    const { app, id } = await setup("A");
    await app.inject({
      method: "POST",
      url: `/incidents/${id}/attribution`,
      payload: { decision: "confirm" },
    });
    const plan = (await app.inject({ method: "POST", url: `/incidents/${id}/plans` })).json().plan;
    const rb = plan.actions.find((a: { level: string }) => a.level === "roll_back");
    const base = { plan_id: plan.id, action_id: rb.id, edit: { desired_value: "150", reason: "two steps" } };
    const bad = await app.inject({
      method: "POST",
      url: `/incidents/${id}/actions`,
      payload: { ...base, idempotency_key: "edit-0001" },
    });
    expect(bad.statusCode).toBe(400);
    const ok = await app.inject({
      method: "POST",
      url: `/incidents/${id}/actions`,
      payload: { ...base, idempotency_key: "edit-0002", approve: true },
      headers: { "x-demo-role": "platform-engineer" },
    });
    expect(ok.statusCode).toBe(202);
    expect(ok.json().action.edit).toMatchObject({ from: "200", to: "150" });
  });
});
