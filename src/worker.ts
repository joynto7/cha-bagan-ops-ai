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

const env = (name: string, fallback?: string) => {
  const value = process.env[name] ?? fallback;
  if (value === undefined) throw new Error(`${name} is not set (copy .env.example to .env)`);
  return value;
};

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
const remediation = createRemediation(
  env("FIXTURES_DIR", "fixtures"),
  clock,
  config.current().safety.selfHealRevertSeconds,
  parseSagaFaults(process.env["SIM_SAGA_FAULTS"]),
);
const fixtures = env("FIXTURES_DIR", "fixtures");
const reasoning = withFaults(
  createReasoning(config.current().raw["reasoning"]),
  fixtures,
  parseFaultEnvironments(process.env["SIM_LLM_FAULTS"]),
);
const observations = new PgObservations(db);
const decide = new DecideIncident({
  observations,
  incidents,
  audit,
  clock,
  config: () => config.current(),
  ids,
  reasoning,
});
const execute = new ExecuteIncident({
  incidents,
  audit,
  clock,
  config: () => config.current(),
  ids,
  decide,
  remediation,
});
const agent = new AgentService({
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
});
const outbox = new PgOutbox(db);
const pollMs = Number(env("WORKER_POLL_MS", "500"));

let running = true;
const shutdown = async () => {
  running = false;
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
    const n = await drainOutbox(outbox, execute, 50, agent);
    if (n > 0) console.log(`worker: processed ${n} job(s)`);
  } catch (err) {
    console.error(`worker: ${(err as Error).message}`);
  }
  await new Promise((r) => setTimeout(r, pollMs));
}
