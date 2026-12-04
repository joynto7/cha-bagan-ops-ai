/**
 * Worker process (Transactional Outbox consumer). Claims outbox jobs with FOR UPDATE SKIP LOCKED,
 * applies actions through the Remediation port (simulated cluster + GitOps saga) and verifies them.
 * It also runs the bounded agent, one step per outbox job.
 * `npm run worker` (reads .env). `SIM_SAGA_FAULTS="corrected/A=ci"` injects a failing saga step;
 * `SIM_LLM_FAULTS="corrected/R"` replays the scripted faulty model outputs for scenario R.
 * The simulated cluster keeps its state in this process: restarting the worker resets it.
 */
import { watchConfig } from "./adapters/config/yaml-config.js";
import { SystemClock } from "./adapters/clock.js";
import { RandomIds } from "./adapters/ids.js";
import { createDb, migrate } from "./adapters/postgres/db.js";
import {
  PgAuditStore,
  PgControls,
  PgIncidents,
  PgObservations,
  PgOutbox,
} from "./adapters/postgres/stores.js";
import { createReasoning, withFaults } from "./adapters/reasoning/factory.js";
import { parseFaultEnvironments } from "./adapters/reasoning/fault.js";
import { AgentService } from "./app/agent/agent.js";
import { createRemediation, parseSagaFaults } from "./adapters/remediation/index.js";
import { DecideIncident } from "./app/decide.js";
import { ExecuteIncident, drainOutbox } from "./app/execute.js";
import { createServer } from "node:http";
import { createSelfTelemetry, traceReasoning, traceRemediation } from "./adapters/otel/bootstrap.js";
import { incidentAttrs, instrument } from "./adapters/otel/instrument.js";
import { PgPlatformState } from "./adapters/postgres/platform.js";

const env = (name: string, fallback?: string) => {
  const value = process.env[name] ?? fallback;
  if (value === undefined) throw new Error(`${name} is not set (copy .env.example to .env)`);
  return value;
};

const workerId = env("WORKER_ID", `worker-${process.pid}`);
const { tracer, metrics } = createSelfTelemetry("chabagan-worker", workerId);

const db = createDb(env("DATABASE_URL"));
await migrate(db);

const clock = new SystemClock();
const ids = new RandomIds();
const config = watchConfig(
  env("PLATFORM_CONFIG", "config/platform.yaml"),
  () => console.log("worker: config reloaded"),
  (err) => console.error(`worker: config rejected, keeping the last good one: ${err.message}`),
);
const incidents = new PgIncidents(db);
const audit = new PgAuditStore(db);
const remediation = traceRemediation(
  tracer,
  metrics,
  createRemediation(
    env("FIXTURES_DIR", "fixtures"),
    clock,
    config.current().safety.selfHealRevertSeconds,
    parseSagaFaults(process.env["SIM_SAGA_FAULTS"]),
  ),
);
const fixtures = env("FIXTURES_DIR", "fixtures");
const reasoning = traceReasoning(
  tracer,
  metrics,
  withFaults(
    createReasoning(config.current().raw["reasoning"]),
    fixtures,
    parseFaultEnvironments(process.env["SIM_LLM_FAULTS"]),
  ),
);
const observations = new PgObservations(db);
const decide = instrument(
  tracer,
  new DecideIncident({
    observations,
    incidents,
    audit,
    clock,
    config: () => config.current(),
    ids,
    reasoning,
  }),
  "stage.decide",
  { attrs: incidentAttrs },
);
const execute = instrument(
  tracer,
  new ExecuteIncident({
    incidents,
    audit,
    clock,
    config: () => config.current(),
    ids,
    decide,
    remediation,
  }),
  "stage.execute",
  {
    attrs: (m, args) => {
      const job = args[0] as { kind?: string; incidentId?: string } | undefined;
      return m === "runJob" && job
        ? { "job.kind": String(job.kind), "incident.id": String(job.incidentId) }
        : incidentAttrs(m, args);
    },
    onResult: (m, _r) => m === "runJob" && metrics.actions.inc({ result: "ok" }),
    onError: (m) => m === "runJob" && metrics.actions.inc({ result: "error" }),
  },
);
const agent = instrument(
  tracer,
  new AgentService({
    incidents,
    observations,
    audit,
    clock,
    config: () => config.current(),
    ids,
    reasoning,
    controls: new PgControls(db),
    decide,
    execute,
  }),
  "agent",
  {
    attrs: (m, args) => {
      const job = args[0] as { incidentId?: string } | undefined;
      return m === "runStep" && job ? { "incident.id": String(job.incidentId) } : incidentAttrs(m, args);
    },
  },
);
const outbox = new PgOutbox(db);
const pollMs = Number(env("WORKER_POLL_MS", "500"));

// Self-metrics for the Collector's prometheus receiver, and a heartbeat in the shared store.
const metricsPort = Number(env("WORKER_METRICS_PORT", "9464"));
const heartbeat = metrics.registry.gauge(
  "chabagan_worker_heartbeat_timestamp_seconds",
  "Last worker loop time",
);
const metricsServer = createServer((req, res) => {
  if (req.url !== "/metrics") {
    res.writeHead(404).end();
    return;
  }
  void metrics.registry
    .render()
    .then((text) => res.writeHead(200, { "content-type": "text/plain; version=0.0.4" }).end(text));
}).listen(metricsPort, "0.0.0.0");
const platformState = new PgPlatformState(db);
let processed = 0;
let lastBeat = 0;

let running = true;
const shutdown = async () => {
  running = false;
  metricsServer.close();
  await tracer.shutdown();
  config.close();
  await db.end();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

console.log(`worker: reasoning ${(await reasoning.status()).adapter}`);
console.log(`worker: draining the outbox every ${pollMs}ms (simulated cluster, labelled simulated)`);
while (running) {
  try {
    // A worker stalled by an operator drill (SIGSTOP) simply stops beating; nothing else is faked.
    if (Date.now() - lastBeat >= 2000) {
      await platformState.beat(workerId, processed, process.pid);
      heartbeat.set(Date.now() / 1000);
      lastBeat = Date.now();
    }
    const n = await drainOutbox(outbox, execute, 50, agent);
    processed += n;
    if (n > 0) tracer.log("INFO", `worker: processed ${n} job(s)`, { "worker.id": workerId });
  } catch (err) {
    tracer.log("ERROR", `worker: ${(err as Error).message}`, { "worker.id": workerId });
  }
  await new Promise((r) => setTimeout(r, pollMs));
}
