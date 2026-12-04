/**
 * Platform configuration as the domain sees it (already validated and with durations in seconds).
 * Parsing YAML and validating shape is the config adapter's job; nothing here knows about files.
 */

export type BudgetingMethod = "occurrences" | "timeslices";
export type LongWindowAssumption = "clean_prior" | "sustained";

export interface RequestMatch {
  /** Field of a request observation, snake_case as in the fixture format (e.g. `is_canary`). */
  readonly field: string;
  readonly equals?: string | number | boolean;
  readonly greaterThan?: number;
}

export interface MetricMatch {
  readonly label: string;
  readonly equals: string;
}

export interface ExclusionRuleConfig {
  readonly id: string;
  readonly enabled: boolean;
  readonly description: string;
  readonly requestMatch: RequestMatch;
  readonly metricMatch: MetricMatch;
}

export interface BurnTierConfig {
  readonly tier: number;
  readonly burnRate: number;
  readonly longWindowSeconds: number;
  readonly shortWindowSeconds: number;
  readonly action: "page" | "ticket";
}

export interface SloTarget {
  readonly objective: number;
  readonly windowDays: number;
  readonly budgetingMethod: BudgetingMethod;
}

export interface PlatformConfig {
  readonly edge: {
    readonly measuredAt: string;
    readonly path: readonly string[];
    readonly offEdge: readonly string[];
  };
  readonly sli: {
    readonly totalMetric: string;
    readonly errorsMetric: string;
    readonly serviceLabel: string;
    readonly aggregateLabelValue: string;
  };
  readonly slo: {
    readonly defaults: SloTarget;
    readonly services: Readonly<Record<string, Partial<SloTarget>>>;
  };
  readonly burnLadder: {
    readonly tiers: readonly BurnTierConfig[];
    readonly missingLongWindowAssumption: LongWindowAssumption;
  };
  readonly exclusions: readonly ExclusionRuleConfig[];
  readonly severity: {
    readonly sev1RequiresPageTier: boolean;
    readonly sev1ProjectionWindowSeconds: number;
    readonly canaryUnhealthyErrorRate: number;
  };
  readonly signals: {
    readonly crashloop: {
      readonly metric: string;
      readonly label: string;
      readonly equals: string;
      readonly subjectLabel: string;
    };
    readonly upstreamRequests: string;
    readonly upstreamRetries: string;
    readonly localRateLimited: string;
  };
  /** Sections owned by later checkpoints are kept as validated but untyped records for now. */
  readonly raw: Readonly<Record<string, unknown>>;
}

/** Effective SLO for a service: per-service override on top of the defaults. */
export function sloFor(config: PlatformConfig, service: string): SloTarget {
  return { ...config.slo.defaults, ...config.slo.services[service] };
}
