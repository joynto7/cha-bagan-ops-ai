import { describe, expect, it } from "vitest";
import { buildApi } from "../../src/api/app.js";
import { FixtureCatalog } from "../../src/adapters/fixture/catalog.js";
import { drainOutbox } from "../../src/app/execute.js";
import { harness } from "../app/harness.js";

async function planned(scenario: string) {
  const h = harness();
  const app = buildApi({
    service: h.service,
    observe: h.observe,
    incidents: h.incidents,
    observations: h.observations,
    catalog: new FixtureCatalog("fixtures"),
    config: h.config,
    ready: async () => true,
  });
  const id = (await app.inject({ method: "POST", url: "/scenarios/replay", payload: { scenario } })).json()
    .incident.id as string;
  await app.inject({ method: "POST", url: `/incidents/${id}/attribution`, payload: { decision: "confirm" } });
  const plan = (await app.inject({ method: "POST", url: `/incidents/${id}/plans` })).json().plan;
  const rollBack = plan.actions.find((a: { level: string }) => a.level === "roll_back");
  const act = (payload: Record<string, unknown>, role = "on-call-sre") =>
    app.inject({
      method: "POST",
      url: `/incidents/${id}/actions`,
      payload: { plan_id: plan.id, action_id: rollBack.id, idempotency_key: "key-0001", ...payload },
      headers: { "x-demo-role": role },
    });
  return { h, app, id, act };
}

describe("API: actions and closure (§12 order)", () => {
  it("400 on a malformed body before anything else", async () => {
    const { act } = await planned("A");
    const r = await act({ idempotency_key: "x" });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("invalid_request");
  });

  it("404 for an action that is not in the plan", async () => {
    const { act } = await planned("A");
    expect((await act({ action_id: "ACT-nope" })).json().error).toBe("plan_action_not_found");
  });

  it("403 when the role cannot approve", async () => {
    const { act } = await planned("A");
    const r = await act({ approve: true }, "service-owner");
    expect(r.statusCode).toBe(403);
    expect(r.json().detail.required_role).toContain("platform-engineer");
  });

  it("409 recent_human_change without approval; 202 then replay 200 with approval", async () => {
    const { h, act, app, id } = await planned("A");
    const refused = await act({});
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe("recent_human_change");
    expect(refused.json().detail.gate.length).toBeGreaterThan(0);

    const ok = await act({ approve: true }, "platform-engineer");
    expect(ok.statusCode).toBe(202);
    const again = await act({ approve: true }, "platform-engineer");
    expect(again.statusCode).toBe(200);
    expect(again.json().replayed).toBe(true);

    const early = await app.inject({
      method: "POST",
      url: `/incidents/${id}/closure`,
      payload: { note: "x" },
    });
    expect(early.statusCode).toBe(409);
    expect(early.json().error).toBe("verification_required");

    await drainOutbox(h.incidents, h.execute);
    const closed = await app.inject({
      method: "POST",
      url: `/incidents/${id}/closure`,
      payload: { note: "recovered" },
    });
    expect(closed.statusCode).toBe(200);
    expect(closed.json().status).toBe("RESOLVED");
    const again2 = await app.inject({
      method: "POST",
      url: `/incidents/${id}/closure`,
      payload: { note: "x" },
    });
    expect(again2.json().error).toBe("invalid_transition");
  });
});
