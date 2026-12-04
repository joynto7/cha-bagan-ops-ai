import { loadConfig } from "../../src/adapters/config/yaml-config.js";
import { FixedClock } from "../../src/adapters/clock.js";
import { FixtureCatalog } from "../../src/adapters/fixture/catalog.js";
import {
  InMemoryAuditStore,
  InMemoryIncidents,
  InMemoryObservations,
} from "../../src/adapters/memory/stores.js";
import { RandomIds } from "../../src/adapters/ids.js";
import { createRemediation, parseSagaFaults } from "../../src/adapters/remediation/index.js";
import { RulesReasoning } from "../../src/adapters/reasoning/rules.js";
import { DecideIncident } from "../../src/app/decide.js";
import { ExecuteIncident } from "../../src/app/execute.js";
import { IncidentService } from "../../src/app/incident-service.js";
import { ObserveScenario } from "../../src/app/observe.js";
import type { Actor, PlatformConfig } from "../../src/core/index.js";

export const sre: Actor = { id: "sre-demo", role: "on-call-sre" };

export function harness(sagaFaults = "") {
  const catalog = new FixtureCatalog("fixtures");
  let loads = 0;
  let config: PlatformConfig = loadConfig("config/platform.yaml");
  const deps = {
    source: { load: (id: string, r: "part1" | "corrected") => (loads++, catalog.load(id, r)) },
    observations: new InMemoryObservations(),
    incidents: new InMemoryIncidents(),
    audit: new InMemoryAuditStore(),
    clock: new FixedClock(new Date("2026-12-02T20:05:00Z")),
    config: () => config,
    ids: new RandomIds(),
  };
  const observe = new ObserveScenario(deps);
  const decide = new DecideIncident({ ...deps, reasoning: new RulesReasoning() });
  const remediation = createRemediation(
    "fixtures",
    deps.clock,
    config.safety.selfHealRevertSeconds,
    parseSagaFaults(sagaFaults),
  );
  const execute = new ExecuteIncident({ ...deps, decide, remediation });
  return {
    ...deps,
    observe,
    decide,
    execute,
    service: new IncidentService(observe, deps.incidents, deps.audit, decide, execute),
    loads: () => loads,
    setObjective(objective: number) {
      config = { ...config, slo: { ...config.slo, defaults: { ...config.slo.defaults, objective } } };
    },
  };
}
