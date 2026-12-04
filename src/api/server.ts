/**
 * Process entry: wires Postgres stores, fixture catalog, the config watcher and the configured
 * Reasoning adapter into the API.
 * `npm run api` (reads .env). A config change recomputes every open incident from stored data.
 */
import { watchConfig } from "../adapters/config/yaml-config.js";
import { SystemClock } from "../adapters/clock.js";
import { FixtureCatalog } from "../adapters/fixture/catalog.js";
import { RandomIds } from "../adapters/ids.js";
import { createDb, migrate, ping } from "../adapters/postgres/db.js";
import {
  PgAuditStore,
  PgControls,
  PgFeedback,
  PgIncidents,
  PgObservations,
} from "../adapters/postgres/stores.js";
import { AdvancedCatalog } from "../adapters/fixture/advanced-loader.js";
import { FixtureEvidenceQuery } from "../adapters/query/case-query.js";
import { AdvancedService } from "../app/advanced.js";
import { createReasoning, localModelEndpoint } from "../adapters/reasoning/factory.js";
import { probeLocalModel } from "../adapters/reasoning/local-llm.js";
import { AgentService } from "../app/agent/agent.js";
import { DecideIncident } from "../app/decide.js";
import { ExecuteIncident } from "../app/execute.js";
import { IncidentService } from "../app/incident-service.js";
import { ObserveScenario } from "../app/observe.js";
import { createSelfTelemetry, traceReasoning } from "../adapters/otel/bootstrap.js";
import { incidentAttrs, instrument } from "../adapters/otel/instrument.js";
import { registerStoreGauges } from "../adapters/otel/platform-metrics.js";
import { probe } from "../adapters/live/http.js";
import { TelemetryRouter } from "../adapters/live/router.js";
import { metaSettings, telemetrySettings } from "../adapters/live/settings.js";
import { PgPlatformState } from "../adapters/postgres/platform.js";
import { PlatformStatusService, reasoningHealth, type DependencyCheck } from "../app/platform-status.js";
import { buildApi } from "./app.js";

const env = (name: string, fallback?: string) => {
  const value = process.env[name] ?? fallback;
  if (value === undefined) throw new Error(`${name} is not set (copy .env.example to .env)`);
  return value;
};

const instance = env("INSTANCE_ID", `api-${env("PORT", "3000")}`);
const { tracer, metrics } = createSelfTelemetry("chabagan-api", instance);

const db = createDb(env("DATABASE_URL"));
await migrate(db);

const observations = new PgObservations(db);
const incidents = new PgIncidents(db);
const audit = new PgAuditStore(db);
const system = { id: "config-watcher", role: "system" as const };

const observeImpl = new ObserveScenario({
  source: new FixtureCatalog(env("FIXTURES_DIR", "fixtures")),
  observations,
  incidents,
  audit,
  clock: new SystemClock(),
  config: () => config.current(),
  ids: new RandomIds(),
});
// A span per pipeline stage: the use cases are wrapped here, at the composition root.
const observe = instrument(tracer, observeImpl, "stage.observe", { attrs: incidentAttrs });

const config = watchConfig(
  env("PLATFORM_CONFIG", "config/platform.yaml"),
  async () => {
    for (const incident of await incidents.list()) {
      if (incident.status !== "RESOLVED") await observe.recompute(incident.id, system);
    }
    console.log("config reloaded; open incidents recomputed from stored observations");
  },
  (err) => console.error(`config rejected, keeping the last good one: ${err.message}`),
);

// Adapter chosen by `reasoning.adapter` in platform.yaml (rules | llm | fault); read at start-up.
const reasoningImpl = createReasoning(config.current().raw["reasoning"]);
const reasoning = traceReasoning(tracer, metrics, reasoningImpl);
const reasoningStatus = await reasoning.status();
console.log(
  `reasoning: ${reasoningStatus.adapter}${reasoningStatus.reason ? ` (${reasoningStatus.reason})` : ""}`,
);

const decide = instrument(
  tracer,
  new DecideIncident({
    observations,
    incidents,
    audit,
    clock: new SystemClock(),
    config: () => config.current(),
    ids: new RandomIds(),
    reasoning,
  }),
  "stage.decide",
  { attrs: incidentAttrs },
);

// The API only enqueues actions (outbox); `npm run worker` applies and verifies them.
const execute = instrument(
  tracer,
  new ExecuteIncident({
    incidents,
    audit,
    clock: new SystemClock(),
    config: () => config.current(),
    ids: new RandomIds(),
    decide,
  }),
  "stage.execute",
  { attrs: incidentAttrs },
);

// Human checkpoints only: the API records them; the worker runs the agent's steps.
const agent = instrument(
  tracer,
  new AgentService({
    incidents,
    observations,
    audit,
    clock: new SystemClock(),
    config: () => config.current(),
    ids: new RandomIds(),
    reasoning,
    controls: new PgControls(db),
    decide,
    execute,
  }),
  "agent",
  { attrs: incidentAttrs },
);

// CP6: dependency state, degraded modes, live telemetry, alerts (R7, R13, R17).
const platformState = new PgPlatformState(db);
const telemetry = () => telemetrySettings(config.current().raw);
const meta = () => metaSettings(config.current().raw);
const router = new TelemetryRouter(telemetry);
registerStoreGauges(metrics, { incidents, state: platformState, config: () => config.current(), meta });
const configuredReasoning = () =>
  String((config.current().raw["reasoning"] as { adapter?: string } | undefined)?.adapter ?? "rules");

const checks = (): DependencyCheck[] => {
  const t = telemetry();
  const m = meta();
  const list: DependencyCheck[] = [
    {
      name: "postgres (state store + audit)",
      impact: "store",
      check: async () =>
        (await ping(db)) ? { up: true, detail: "ok" } : { up: false, detail: "ping failed" },
    },
    {
      name: "worker",
      impact: "worker",
      check: async () => {
        const hb = await platformState.latestHeartbeat();
        if (!hb) return { up: false, detail: "no worker heartbeat recorded" };
        return hb.ageSeconds <= m.workerStallSeconds
          ? { up: true, detail: `heartbeat ${hb.ageSeconds.toFixed(1)}s ago (${hb.workerId})` }
          : {
              up: false,
              detail: `last heartbeat ${hb.ageSeconds.toFixed(0)}s ago > ${m.workerStallSeconds}s`,
            };
      },
    },
    {
      name: "reasoning (LLM)",
      impact: "llm",
      check: async () => {
        const health = reasoningHealth(await reasoningImpl.status(), configuredReasoning());
        // A local model is also probed (token-free) so a dead server or missing model shows at once.
        const local = localModelEndpoint(config.current().raw["reasoning"]);
        if (!health.up || !local) return health;
        const served = await probeLocalModel({ ...local, timeoutMs: m.probeTimeoutMs });
        return served.up ? health : { up: false, detail: `${health.detail} — ${served.detail}` };
      },
    },
    {
      name: "otel collector",
      impact: "collector",
      check: () => probe(t.collectorHealthUrl, m.probeTimeoutMs),
    },
  ];
  if (t.adapter === "live") {
    list.push(
      {
        name: "prometheus",
        impact: "telemetry",
        check: () => probe(`${t.prometheusUrl}/-/ready`, m.probeTimeoutMs),
      },
      { name: "loki", impact: "telemetry", check: () => probe(`${t.lokiUrl}/ready`, m.probeTimeoutMs) },
      { name: "tempo", impact: "telemetry", check: () => probe(`${t.tempoUrl}/ready`, m.probeTimeoutMs) },
      {
        name: "alerting dead-man's switch",
        impact: "alerting",
        check: async () => {
          const res = await fetch(`${t.prometheusUrl}/api/v1/alerts`, {
            signal: AbortSignal.timeout(m.probeTimeoutMs),
          });
          const body = (await res.json()) as {
            data?: { alerts?: { labels?: { alertname?: string }; state?: string }[] };
          };
          const ok = (body.data?.alerts ?? []).some(
            (a) => a.labels?.alertname === "Watchdog" && a.state === "firing",
          );
          return { up: ok, detail: ok ? "Watchdog firing" : "Watchdog not firing" };
        },
      },
    );
  }
  return list;
};
const status = new PlatformStatusService(instance, checks);

const advanced = new AdvancedService(
  new AdvancedCatalog(env("FIXTURES_DIR", "fixtures")),
  new FixtureEvidenceQuery(),
  new PgFeedback(db),
  () => config.current(),
  new SystemClock(),
  reasoning,
);

const app = buildApi({
  agent,
  advanced,
  service: new IncidentService(observe, incidents, audit, decide, execute),
  observe,
  incidents,
  observations,
  catalog: new FixtureCatalog(env("FIXTURES_DIR", "fixtures")),
  config: () => config.current(),
  ready: () => ping(db),
  platform: {
    status,
    metrics,
    tracer,
    router,
    telemetry,
    state: platformState,
    reasoningStatus: () => reasoningImpl.status(),
  },
});

const port = Number(env("PORT", "3000"));
await app.listen({ port, host: env("HOST", "127.0.0.1") });
tracer.log("INFO", `API ${instance} listening on http://127.0.0.1:${port}`, {
  "service.instance.id": instance,
});

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  // Drain: readiness fails first so the balancer stops routing here, then close.
  status.drain();
  tracer.log("WARN", `API ${instance} draining`, {});
  await new Promise((r) => setTimeout(r, Number(env("DRAIN_MS", "3000"))));
  await tracer.shutdown();
  config.close();
  await app.close();
  await db.end();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
