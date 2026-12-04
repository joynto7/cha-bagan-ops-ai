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
import { createReasoning } from "../adapters/reasoning/factory.js";
import { AgentService } from "../app/agent/agent.js";
import { DecideIncident } from "../app/decide.js";
import { ExecuteIncident } from "../app/execute.js";
import { IncidentService } from "../app/incident-service.js";
import { ObserveScenario } from "../app/observe.js";
import { createSelfTelemetry, traceReasoning } from "../adapters/otel/bootstrap.js";
import { incidentAttrs, instrument } from "../adapters/otel/instrument.js";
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
  await tracer.shutdown();
  config.close();
  await app.close();
  await db.end();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
