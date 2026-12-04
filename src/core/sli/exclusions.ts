/**
 * Exclusion rules as Specifications (Strategy + Specification, statement §19). Each rule is built
 * from config, matches request rows and metric series, and explains what it removed in plain words.
 */
import type { ExclusionRuleConfig } from "../model/config.js";
import type { RequestObservation } from "../model/observations.js";

/** Request fields a rule may match, in the fixture's snake_case spelling. */
const REQUEST_FIELDS: Readonly<Record<string, (r: RequestObservation) => string | number | boolean>> = {
  timestamp: (r) => r.timestamp,
  route: (r) => r.route,
  service: (r) => r.service,
  outcome: (r) => r.outcome,
  attempt_number: (r) => r.attemptNumber,
  is_canary: (r) => r.isCanary,
  mesh_rejected: (r) => r.meshRejected,
  latency_ms: (r) => r.latencyMs,
};

export interface ExclusionRule {
  readonly id: string;
  readonly description: string;
  matchesRequest(request: RequestObservation): boolean;
  matchesSeries(labels: Readonly<Record<string, string>>): boolean;
  /** e.g. `removed 4,242 requests: is_canary = true`. */
  explainRequests(removed: number): string;
  explainSeries(removed: number): string;
}

export const formatCount = (n: number): string => n.toLocaleString("en-US");

export function buildExclusionRule(config: ExclusionRuleConfig): ExclusionRule {
  const { requestMatch: rm, metricMatch: mm } = config;
  const read = REQUEST_FIELDS[rm.field];
  if (!read) {
    throw new Error(`exclusion ${config.id}: unknown request field "${rm.field}"`);
  }
  const requestCondition =
    rm.greaterThan !== undefined ? `${rm.field} > ${rm.greaterThan}` : `${rm.field} = ${String(rm.equals)}`;
  const seriesCondition = `${mm.label} = ${mm.equals}`;
  return {
    id: config.id,
    description: config.description,
    matchesRequest(request) {
      const value = read(request);
      if (rm.greaterThan !== undefined) return typeof value === "number" && value > rm.greaterThan;
      return String(value) === String(rm.equals);
    },
    matchesSeries(labels) {
      return labels[mm.label] === mm.equals;
    },
    explainRequests: (removed) => `removed ${formatCount(removed)} requests: ${requestCondition}`,
    explainSeries: (removed) => `removed ${formatCount(removed)} requests: ${seriesCondition}`,
  };
}

/** Enabled rules, in config order (order decides which rule claims a row two rules both match). */
export function buildExclusionRules(configs: readonly ExclusionRuleConfig[]): ExclusionRule[] {
  return configs.filter((c) => c.enabled).map(buildExclusionRule);
}
