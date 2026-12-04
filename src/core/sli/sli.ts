/**
 * User-visible SLI at the edge (R1), computed independently from request observations and from
 * metric series, with every exclusion rule's effect and the SLI recomputed without each rule.
 */
import type { PlatformConfig } from "../model/config.js";
import type { MetricSeries, RequestObservation } from "../model/observations.js";
import { buildExclusionRules, type ExclusionRule } from "./exclusions.js";
import { leafSeries, sumValues } from "./metric-rollup.js";

export interface SliValue {
  readonly total: number;
  readonly errors: number;
  readonly good: number;
  /** good / total; null when no eligible requests remain. */
  readonly sli: number | null;
  readonly errorRate: number | null;
}

export interface RuleEffect {
  readonly ruleId: string;
  readonly description: string;
  readonly removedTotal: number;
  readonly removedErrors: number;
  readonly explanation: string;
  /** The SLI if this one rule were switched off and every other enabled rule kept. */
  readonly withoutRule: SliValue;
}

export interface PathResult {
  readonly path: "requests" | "metrics";
  /** No exclusions at all. */
  readonly raw: SliValue;
  /** All enabled exclusions applied. */
  readonly value: SliValue;
  readonly rules: readonly RuleEffect[];
  readonly notes: readonly string[];
}

export interface SliReport {
  readonly measuredAt: string;
  readonly requests: PathResult;
  readonly metrics: PathResult;
  /** True when both paths give the same eligible total and error count. */
  readonly pathsAgree: boolean;
}

export function sliValue(total: number, errors: number): SliValue {
  const good = total - errors;
  return {
    total,
    errors,
    good,
    sli: total > 0 ? good / total : null,
    errorRate: total > 0 ? errors / total : null,
  };
}

// ---------------------------------------------------------------- request path

interface RequestTally {
  readonly value: SliValue;
  readonly claimed: ReadonlyMap<string, { total: number; errors: number }>;
}

/** Each row is claimed by the first rule that matches it, so removed counts never double up. */
function tallyRequests(
  requests: readonly RequestObservation[],
  rules: readonly ExclusionRule[],
): RequestTally {
  const claimed = new Map(rules.map((r) => [r.id, { total: 0, errors: 0 }]));
  let total = 0;
  let errors = 0;
  for (const request of requests) {
    const rule = rules.find((r) => r.matchesRequest(request));
    const failed = request.outcome === "error";
    if (rule) {
      const c = claimed.get(rule.id)!;
      c.total += 1;
      if (failed) c.errors += 1;
      continue;
    }
    total += 1;
    if (failed) errors += 1;
  }
  return { value: sliValue(total, errors), claimed };
}

export function requestPathSli(
  requests: readonly RequestObservation[],
  rules: readonly ExclusionRule[],
): PathResult {
  const all = tallyRequests(requests, rules);
  return {
    path: "requests",
    raw: tallyRequests(requests, []).value,
    value: all.value,
    rules: rules.map((rule) => {
      const c = all.claimed.get(rule.id)!;
      return {
        ruleId: rule.id,
        description: rule.description,
        removedTotal: c.total,
        removedErrors: c.errors,
        explanation: rule.explainRequests(c.total),
        withoutRule: tallyRequests(
          requests,
          rules.filter((r) => r !== rule),
        ).value,
      };
    }),
    notes: [],
  };
}

// ---------------------------------------------------------------- metric path

interface MetricTally {
  readonly value: SliValue;
  readonly removed: ReadonlyMap<string, { total: number; errors: number }>;
  readonly notes: readonly string[];
}

function tallyMetrics(
  totals: readonly MetricSeries[],
  errors: readonly MetricSeries[],
  rules: readonly ExclusionRule[],
  metricMatchLabel: (rule: ExclusionRule) => string,
): MetricTally {
  const claimedTotals = new Set<MetricSeries>();
  const claimedErrors = new Set<MetricSeries>();
  const removed = new Map<string, { total: number; errors: number }>();
  const notes: string[] = [];
  for (const rule of rules) {
    const errorSlices = errors.filter((s) => !claimedErrors.has(s) && rule.matchesSeries(s.labels));
    errorSlices.forEach((s) => claimedErrors.add(s));
    const removedErrors = sumValues(errorSlices);
    const label = metricMatchLabel(rule);
    let removedTotal: number;
    if (totals.some((s) => label in s.labels)) {
      const totalSlices = totals.filter((s) => !claimedTotals.has(s) && rule.matchesSeries(s.labels));
      totalSlices.forEach((s) => claimedTotals.add(s));
      removedTotal = sumValues(totalSlices);
    } else {
      // Totals are not broken down by this label: the excluded requests sit inside the total too,
      // and the error slice is the only count we have of them.
      removedTotal = removedErrors;
      if (removedErrors > 0) {
        notes.push(`${rule.id}: totals carry no "${label}" label; matching error slice removed from totals`);
      }
    }
    removed.set(rule.id, { total: removedTotal, errors: removedErrors });
  }
  const sumRemoved = (k: "total" | "errors") => [...removed.values()].reduce((t, r) => t + r[k], 0);
  return {
    value: sliValue(sumValues(totals) - sumRemoved("total"), sumValues(errors) - sumRemoved("errors")),
    removed,
    notes,
  };
}

export function metricPathSli(
  series: readonly MetricSeries[],
  rules: readonly ExclusionRule[],
  config: PlatformConfig,
): PathResult {
  const { totalMetric, errorsMetric, serviceLabel, aggregateLabelValue } = config.sli;
  const atEdge = (name: string) =>
    leafSeries(
      series.filter((s) => s.name === name && s.labels[serviceLabel] === config.edge.measuredAt),
      aggregateLabelValue,
    );
  const totals = atEdge(totalMetric);
  const errors = atEdge(errorsMetric);
  const labelOf = new Map(config.exclusions.map((e) => [e.id, e.metricMatch.label]));
  const label = (rule: ExclusionRule) => labelOf.get(rule.id) ?? "";
  const all = tallyMetrics(totals, errors, rules, label);
  const notes = [...all.notes];
  if (totals.length === 0) notes.push(`no ${totalMetric} series for ${config.edge.measuredAt}`);
  return {
    path: "metrics",
    raw: tallyMetrics(totals, errors, [], label).value,
    value: all.value,
    rules: rules.map((rule) => {
      const r = all.removed.get(rule.id)!;
      return {
        ruleId: rule.id,
        description: rule.description,
        removedTotal: r.total,
        removedErrors: r.errors,
        explanation: rule.explainSeries(r.total),
        withoutRule: tallyMetrics(
          totals,
          errors,
          rules.filter((x) => x !== rule),
          label,
        ).value,
      };
    }),
    notes,
  };
}

// ---------------------------------------------------------------- both paths

export function computeSli(
  requests: readonly RequestObservation[],
  series: readonly MetricSeries[],
  config: PlatformConfig,
): SliReport {
  const rules = buildExclusionRules(config.exclusions);
  const req = requestPathSli(requests, rules);
  const met = metricPathSli(series, rules, config);
  return {
    measuredAt: config.edge.measuredAt,
    requests: req,
    metrics: met,
    pathsAgree: req.value.total === met.value.total && req.value.errors === met.value.errors,
  };
}
