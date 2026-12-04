import { describe, expect, it } from "vitest";
import { buildApi } from "../../src/api/app.js";
import { FixtureCatalog } from "../../src/adapters/fixture/catalog.js";
import { IncidentService } from "../../src/app/incident-service.js";
import { harness } from "../app/harness.js";

function api(ready = true) {
  const h = harness();
  const app = buildApi({
    service: new IncidentService(h.observe, h.incidents, h.audit),
    observe: h.observe,
    incidents: h.incidents,
    observations: h.observations,
    catalog: new FixtureCatalog("fixtures"),
    config: h.config,
    ready: async () => ready,
  });
  return { app, h };
}

const replay = (app: ReturnType<typeof api>["app"], payload: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: "POST", url: "/scenarios/replay", payload: payload as object, headers });

describe("API", () => {
  it("GET /health is always ok", async () => {
    expect((await api(false).app.inject("/health")).json()).toEqual({ status: "ok" });
  });

  it("GET /ready reflects the store", async () => {
    expect((await api(true).app.inject("/ready")).statusCode).toBe(200);
    const down = await api(false).app.inject("/ready");
    expect(down.statusCode).toBe(503);
    expect(down.json()).toEqual({
      error: "not_ready",
      message: "shared store unreachable",
      detail: { store: "down" },
    });
  });

  it("GET /services and /slo come from config", async () => {
    const { app } = api();
    const services = (await app.inject("/services")).json();
    expect(services.services.filter((s: { onEdgePath: boolean }) => !s.onEdgePath).length).toBeGreaterThan(0);
    const slo = (await app.inject("/slo")).json();
    expect(slo.defaults.objective).toBe(0.999);
    expect(slo.burnLadder.tiers[0]).toEqual({
      tier: 1,
      burnRate: 14.4,
      longWindow: "1h",
      shortWindow: "5m",
      action: "page",
    });
  });

  it("GET /scenarios lists the catalog", async () => {
    const r = (await api().app.inject("/scenarios?reading=part1")).json();
    expect(r.scenarios).toHaveLength(8);
  });

  it("POST /scenarios/replay opens an incident with its history", async () => {
    const { app } = api();
    const res = await replay(app, { scenario: "A" }, { "x-demo-role": "platform-engineer" });
    expect(res.statusCode).toBe(201);
    const { incident } = res.json();
    expect(incident.severity).toBe("SEV-1");
    const list = (await app.inject("/incidents")).json();
    expect(list.incidents.map((i: { id: string }) => i.id)).toEqual([incident.id]);
    const history = (await app.inject(`/incidents/${incident.id}/history`)).json();
    expect(history.events.map((e: { type: string }) => e.type)).toEqual([
      "incident_detected",
      "indicator_computed",
      "severity_changed",
    ]);
    expect(history.events[0].actor).toEqual({ id: "demo-platform-engineer", role: "platform-engineer" });
  });

  it("validates fields before resolving identifiers (§12 order)", async () => {
    const { app } = api();
    const missing = await replay(app, {});
    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toMatchObject({ error: "invalid_request", detail: { field: "scenario" } });
    const extra = await replay(app, { scenario: "A", sneaky: true });
    expect(extra.statusCode).toBe(400);
    const unknown = await replay(app, { scenario: "Z" });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toEqual({
      error: "scenario_not_found",
      message: 'unknown scenario "Z"',
      detail: { scenario: "Z" },
    });
  });

  it("rejects roles a client may not claim", async () => {
    const res = await replay(api().app, { scenario: "A" }, { "x-demo-role": "agent" });
    expect(res.statusCode).toBe(400);
    expect(res.json().detail.field).toBe("x-demo-role");
  });

  it("GET /observations/:scenario needs ingested data, then assesses it", async () => {
    const { app } = api();
    expect((await app.inject("/observations/C")).statusCode).toBe(404);
    await replay(app, { scenario: "C" });
    const a = (await app.inject("/observations/C")).json();
    expect(a.blastRadius.shed.rate).toBe(0.3);
  });

  it("recompute after an SLO change reads stored data", async () => {
    const { app, h } = api();
    const { incident } = (await replay(app, { scenario: "A" })).json();
    h.setObjective(0.99);
    const res = await app.inject({ method: "POST", url: `/incidents/${incident.id}/recompute` });
    expect(res.json().severity).toBe("SEV-2");
    expect(h.loads()).toBe(1);
  });

  it("unknown incident and route return the error body", async () => {
    const { app } = api();
    expect((await app.inject("/incidents/nope")).json()).toMatchObject({ error: "incident_not_found" });
    expect((await app.inject("/nope")).json()).toMatchObject({ error: "route_not_found" });
  });
});
