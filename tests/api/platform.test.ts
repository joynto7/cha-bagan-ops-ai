/** CP6 API behaviour: readiness follows dependency state, the read-only gate, /metrics, telemetry failover. */
import { describe, expect, it } from "vitest";
import { buildApi } from "../../src/api/app.js";
import { FixtureCatalog } from "../../src/adapters/fixture/catalog.js";
import { createPlatformMetrics } from "../../src/adapters/otel/platform-metrics.js";
import { Tracer } from "../../src/adapters/otel/tracer.js";
import { TelemetryRouter } from "../../src/adapters/live/router.js";
import { telemetrySettings } from "../../src/adapters/live/settings.js";
import type { PgPlatformState } from "../../src/adapters/postgres/platform.js";
import { PlatformStatusService } from "../../src/app/platform-status.js";
import { harness } from "../app/harness.js";

function api(storeUp: boolean) {
  const h = harness();
  const telemetry = () => ({
    ...telemetrySettings(h.config().raw),
    adapter: "live" as const,
    lokiUrl: "http://127.0.0.1:9",
    timeoutMs: 300,
  });
  const app = buildApi({
    service: h.service,
    observe: h.observe,
    incidents: h.incidents,
    observations: h.observations,
    catalog: new FixtureCatalog("fixtures"),
    config: h.config,
    ready: async () => storeUp,
    platform: {
      status: new PlatformStatusService("api-test", () => [
        {
          name: "postgres",
          impact: "store",
          check: async () => ({ up: storeUp, detail: storeUp ? "ok" : "down" }),
        },
      ]),
      metrics: createPlatformMetrics(),
      tracer: new Tracer({ "service.name": "test" }, null),
      router: new TelemetryRouter(telemetry),
      telemetry,
      state: {} as PgPlatformState,
      reasoningStatus: async () => ({ adapter: "rules", available: true }),
    },
  });
  return app;
}

describe("platform API (R13, R17)", () => {
  it("is ready while the store is up and names the instance", async () => {
    const r = await api(true).inject("/ready");
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ status: "ready", instance: "api-test", mode: "normal" });
  });

  it("is not ready and refuses state changes when the store is down (fail-closed)", async () => {
    const app = api(false);
    expect((await app.inject("/ready")).statusCode).toBe(503);
    const r = await app.inject({
      method: "POST",
      url: "/scenarios/replay",
      payload: { scenario: "A" },
      headers: { "x-demo-role": "on-call-sre" },
    });
    expect(r.statusCode).toBe(503);
    expect(r.json().error).toBe("read_only_mode");
  });

  it("exposes request metrics for the Collector, without counting probes", async () => {
    const app = api(true);
    await app.inject("/scenarios?reading=corrected");
    await app.inject("/ready");
    const text = (await app.inject("/metrics")).body;
    expect(text).toContain('chabagan_http_requests_total{code="200",method="GET",route="/scenarios"} 1');
    expect(text).not.toContain('route="/ready"');
  });

  it("serves a log query from the stored replay when Loki is down, labelled degraded", async () => {
    const app = api(true);
    await app.inject({
      method: "POST",
      url: "/scenarios/replay",
      payload: { scenario: "A" },
      headers: { "x-demo-role": "on-call-sre" },
    });
    const r = await app.inject("/telemetry/query?signal=logs&service=ledger-service&scenario=A&minutes=4320");
    expect(r.statusCode).toBe(200);
    expect(r.json().provenance.degraded).toBe(true);
  });

  it("answers 503 telemetry_unavailable when no path is left", async () => {
    const r = await api(true).inject("/telemetry/query?signal=logs&service=ledger-service");
    expect(r.statusCode).toBe(503);
    expect(r.json().error).toBe("telemetry_unavailable");
  });
});

describe("platform API validation", () => {
  it("rejects an out-of-range query with 400, not 500", async () => {
    const r = await api(true).inject("/telemetry/query?signal=logs&minutes=99999");
    expect(r.statusCode).toBe(400);
  });
});
