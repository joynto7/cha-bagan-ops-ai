import { loadConfig } from "../../src/adapters/config/yaml-config.js";
import { loadCompactFixture } from "../../src/adapters/fixture/compact-loader.js";
import type { PlatformConfig } from "../../src/core/index.js";

export const config = (): PlatformConfig => loadConfig("config/platform.yaml");
export const scenario = (id: string, reading: "part1" | "corrected" = "corrected") =>
  loadCompactFixture(
    `${reading === "corrected" ? "fixtures/corrected" : "fixtures"}/scenario-${id}.compact.json`,
  );

export function withObjective(base: PlatformConfig, objective: number): PlatformConfig {
  return { ...base, slo: { ...base.slo, defaults: { ...base.slo.defaults, objective } } };
}
