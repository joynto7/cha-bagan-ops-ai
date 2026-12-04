import type { AutonomyLevel } from "./incident.js";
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

/** Proxy failure modes that all look like a 503 (plus the 429 limiter) and must be told apart (R2). */
export type FailureMode =
  "pool_overflow" | "host_ejection" | "deadline_exceeded" | "upstream_error" | "rate_limited" | "unknown";

export interface MechanismField {
  /** Substring of the changed field path, e.g. `connectionPool.tcp.maxConnections`. */
  readonly match: string;
  /** Metric that distinguishes this field's effect. */
  readonly metric: string;
  /** Whether the metric shows the effect by being positive or by dropping to zero. */
  readonly when: "positive" | "zero";
}

export interface MechanismConfig {
  readonly mode: FailureMode;
  readonly flags: readonly string[];
  readonly objectKinds: readonly string[];
  readonly meaning: string;
  readonly fields: readonly MechanismField[];
}

/** R8: SLO evaluation over 1-minute counters. */
export interface ObserveConfig {
  readonly stepSeconds: number;
  readonly merchantLabel: string;
  readonly routeLabel: string;
  readonly latency: {
    readonly bucketMetric: string;
    readonly thresholdLe: string;
    readonly objective: number;
  };
  readonly lowTrafficMinEvents: number;
  readonly noDataAfterSeconds: number;
}

export type SeenAt = "local" | "both" | "destination" | "any";

/** R10: one Envoy response_flags x reporter class. */
export interface ResponseClassConfig {
  readonly id: string;
  readonly flags: readonly string[];
  readonly seenAt: SeenAt;
  readonly family: string;
  readonly meaning: string;
}

export interface ChangeFamilyConfig {
  readonly id: string;
  readonly layer: "mesh" | "application";
  readonly objectKinds: readonly string[];
  readonly fields: readonly string[];
  readonly demandMetric: string | null;
}

export interface ChangesConfig {
  readonly families: readonly ChangeFamilyConfig[];
  readonly serviceAccountPattern: string;
  readonly onsetToleranceSeconds: number;
  readonly bindingToleranceSeconds: number;
  readonly minShare: number;
  readonly ejectionHealthMetric: string;
}

export interface SaturationSignal {
  readonly active: string;
  readonly max: string;
  readonly waiting: string;
}

export interface CorrelateConfig {
  readonly maxQueries: number;
  readonly serviceAliases: readonly string[];
  readonly alertGroupWindowSeconds: number;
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
  readonly safety: {
    readonly humanRecencySeconds: number;
    readonly emergencyPattern: string;
    readonly botAuthorPattern: string;
    readonly selfHealRevertSeconds: number;
  };
  readonly autonomy: {
    readonly defaultLevel: AutonomyLevel;
    /** Ladder levels L3 may execute without a human approval. */
    readonly l3Allowlist: readonly string[];
  };
  /** R16 budget guardrail: any breach stops the agent and escalates with the trajectory. */
  readonly agentBudget: {
    readonly maxSteps: number;
    readonly maxToolCalls: number;
    readonly maxTokens: number;
    readonly maxWallClockSeconds: number;
    readonly maxExecutedActionsPerHour: number;
    /** An identical proposal seen this many times before is a loop. */
    readonly identicalRepeats: number;
  };
  /** R16 input guardrail: phrases that mark text in telemetry as a suspected instruction to the agent. */
  readonly guardrails: { readonly injectionPatterns: readonly string[] };
  readonly verification: {
    readonly holdPeriodSeconds: number;
    readonly bucketSeconds: number;
    /** Failed verifications before the incident escalates instead of looping. */
    readonly maxAttempts: number;
  };
  readonly attribution: {
    readonly mechanisms: readonly MechanismConfig[];
    readonly upstreamHealth: { readonly replicasReady: string; readonly ejections: string };
  };
  readonly observe: ObserveConfig;
  readonly responseClasses: readonly ResponseClassConfig[];
  readonly changes: ChangesConfig;
  readonly dependency: { readonly saturation: readonly SaturationSignal[] };
  readonly correlate: CorrelateConfig;
  /** Sections owned by later checkpoints are kept as validated but untyped records for now. */
  readonly raw: Readonly<Record<string, unknown>>;
}

/** Effective SLO for a service: per-service override on top of the defaults. */
export function sloFor(config: PlatformConfig, service: string): SloTarget {
  return { ...config.slo.defaults, ...config.slo.services[service] };
}
