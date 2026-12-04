import { loadConfig } from "../../src/adapters/config/yaml-config.js";
import { FixedClock } from "../../src/adapters/clock.js";
import { FixtureCatalog } from "../../src/adapters/fixture/catalog.js";
import {
  InMemoryAuditStore,
  InMemoryIncidents,
  InMemoryObservations,
} from "../../src/adapters/memory/stores.js";
import { RandomIds } from "../../src/adapters/ids.js";
import { ObserveScenario } from "../../src/app/observe.js";
import type { Actor, PlatformConfig } from "../../src/core/index.js";

export const sre: Actor = { id: "sre-demo", role: "on-call-sre" };

export function harness() {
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
  return {
    ...deps,
    observe: new ObserveScenario(deps),
    loads: () => loads,
    setObjective(objective: number) {
      config = { ...config, slo: { ...config.slo, defaults: { ...config.slo.defaults, objective } } };
    },
  };
}
