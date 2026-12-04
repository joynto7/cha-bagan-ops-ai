/**
 * Remediation adapters, simulated (§14D): a cluster with a GitOps controller and a revert-PR saga.
 * `SIM_SAGA_FAULTS="corrected/A=ci,part1/F=sync_confirmed"` injects a failing saga step for demos.
 */
import type { Clock } from "../../ports/clock.js";
import type { Remediation } from "../../ports/remediation.js";
import { GitOpsRemediation, type SagaFaults } from "./gitops-saga.js";
import { SimulatedCluster } from "./simulated-cluster.js";

export function parseSagaFaults(spec: string | undefined): SagaFaults {
  const faults: Record<string, string> = {};
  for (const pair of (spec ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)) {
    const [environment, step] = pair.split("=");
    if (environment && step) faults[environment] = step;
  }
  return faults;
}

export function createRemediation(
  fixturesDir: string,
  clock: Clock,
  selfHealRevertSeconds: number,
  faults: SagaFaults = {},
): Remediation {
  return new GitOpsRemediation(new SimulatedCluster(fixturesDir, clock, selfHealRevertSeconds), faults);
}

export { GitOpsRemediation, SimulatedCluster };
