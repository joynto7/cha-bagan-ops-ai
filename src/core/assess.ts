/**
 * Observe stage, pure: one observation set + config → SLI, burn ladder, blast radius and severity.
 * Runs again on the same stored data whenever the config changes (no re-ingest).
 */
import { evaluateLadder, type LadderReport } from "./burn/ladder.js";
import { computeBlastRadius, type BlastRadius } from "./impact/blast-radius.js";
import { assessSeverity, type SeverityAssessment } from "./impact/severity.js";
import { sloFor, type PlatformConfig } from "./model/config.js";
import type { ObservationSet } from "./model/observations.js";
import { computeSli, type SliReport } from "./sli/sli.js";

export interface Assessment {
  readonly scenarioId: string;
  readonly window: { readonly start: string; readonly end: string; readonly observedSeconds: number };
  readonly objective: number;
  readonly sli: SliReport;
  readonly ladder: LadderReport;
  readonly blastRadius: BlastRadius;
  readonly severity: SeverityAssessment;
}

export function assess(set: ObservationSet, config: PlatformConfig): Assessment {
  const observedSeconds = (Date.parse(set.window.end) - Date.parse(set.window.start)) / 1000;
  const objective = sloFor(config, config.edge.measuredAt).objective;
  const sli = computeSli(set.requests, set.metrics, config);
  const ladder = evaluateLadder({
    errors: sli.requests.value.errors,
    total: sli.requests.value.total,
    observedSeconds,
    objective,
    tiers: config.burnLadder.tiers,
    assumption: config.burnLadder.missingLongWindowAssumption,
  });
  const blastRadius = computeBlastRadius(set.requests, set.metrics, config);
  return {
    scenarioId: set.scenarioId,
    window: { start: set.window.start, end: set.window.end, observedSeconds },
    objective,
    sli,
    ladder,
    blastRadius,
    severity: assessSeverity(ladder, blastRadius, config),
  };
}
