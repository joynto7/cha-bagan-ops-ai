/**
 * The advanced analysis pipeline for one case (Pipes & Filters):
 *   classify (flags × reporter) → correlate (query-backed evidence, joins, orphans) → rank changes by
 *   mechanism (+ learned preferences) → group alert storms → per-route SLOs (gray failure).
 */
import { classify, type Classification } from "../attribution/classify.js";
import { rankChanges, type LearnedPreference, type RankedAttribution } from "../attribution/rank.js";
import { correlate, type Correlation } from "../correlate/correlate.js";
import { groupAlerts, type StormGrouping } from "../correlate/storm.js";
import type { AdvancedCase } from "../model/advanced.js";
import type { PlatformConfig } from "../model/config.js";
import { buildSlis } from "../observe/sli-inputs.js";
import { evalSettings, evaluateSli, type SloEvaluation } from "../observe/slo-eval.js";

export interface RouteImpact {
  readonly evaluations: readonly SloEvaluation[];
  readonly latencyFiring: readonly string[];
  readonly availabilityFiring: readonly string[];
  readonly routes: number;
  readonly reading: string;
}

export interface AdvancedAnalysis {
  readonly caseId: string;
  readonly title: string;
  readonly variantOf: string | null;
  readonly window: AdvancedCase["window"];
  readonly classification: Classification;
  readonly correlation: Correlation;
  readonly attribution: RankedAttribution;
  readonly storm: StormGrouping | null;
  readonly routes: RouteImpact | null;
}

export function analyzeCase(
  kase: AdvancedCase,
  config: PlatformConfig,
  preferences: readonly LearnedPreference[] = [],
): AdvancedAnalysis {
  const classification = classify(kase, config);
  const correlation = correlate(kase, classification, config);
  const attribution = rankChanges(kase, classification, config, preferences);
  return {
    caseId: kase.id,
    title: kase.title,
    variantOf: kase.variantOf,
    window: kase.window,
    classification,
    correlation,
    attribution,
    storm: groupAlerts(kase, config),
    routes: routeImpact(kase, config),
  };
}

function routeImpact(kase: AdvancedCase, config: PlatformConfig): RouteImpact | null {
  if (kase.counters.length === 0) return null;
  const { inputs } = buildSlis(kase.counters, config, config.observe.routeLabel);
  const settings = evalSettings(config);
  const evaluations = inputs.map((i) => evaluateSli(i, settings));
  const subjects = new Set(evaluations.map((e) => e.subject));
  const firing = (kind: string) =>
    evaluations.filter((e) => e.kind === kind && e.firing).map((e) => e.subject);
  const latencyFiring = firing("latency");
  const availabilityFiring = firing("availability");
  return {
    evaluations,
    latencyFiring,
    availabilityFiring,
    routes: subjects.size,
    reading:
      latencyFiring.length > 0 && availabilityFiring.length === 0
        ? `gray failure: the latency SLI fires on ${latencyFiring.join(", ")} while availability fires on none — blast radius limited to ${latencyFiring.length} of ${subjects.size} routes`
        : `latency SLI firing on ${latencyFiring.length || "no"} route(s), availability on ${availabilityFiring.length || "no"} route(s) of ${subjects.size}`,
  };
}
