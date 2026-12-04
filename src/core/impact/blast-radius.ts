/**
 * Blast radius (R3): what is measurably affected, split into what users saw and what happened
 * inside the mesh. Only services and routes with measured failures are listed (no widening to a
 * whole namespace). Retry amplification comes from counters; the budget is charged once per request.
 */
import type { PlatformConfig } from "../model/config.js";
import type { MetricSeries, RequestObservation } from "../model/observations.js";
import { buildExclusionRules } from "../sli/exclusions.js";

export interface RateCount {
  readonly count: number;
  readonly total: number;
  readonly rate: number | null;
}

export interface AffectedService {
  readonly service: string;
  readonly failedAttempts: number;
  readonly onEdgePath: boolean;
}

export interface AffectedRoute {
  readonly route: string;
  readonly failed: number;
  readonly total: number;
  readonly errorRate: number;
}

export interface BlastRadius {
  readonly affectedServices: readonly AffectedService[];
  readonly affectedRoutes: readonly AffectedRoute[];
  /** First attempts of user requests that remain after exclusions (what the SLI charges). */
  readonly userVisible: RateCount;
  /** Every attempt that reached the mesh's upstreams, retries included. */
  readonly internal: RateCount;
  readonly retry: {
    readonly retryAttempts: number;
    /** attempts / first attempts, from request rows. */
    readonly amplificationFromRequests: number | null;
    /** upstream requests / (upstream requests - retries), from counters. */
    readonly amplificationFromCounters: number | null;
    /** True when retried attempts are excluded so each user request is charged at most once. */
    readonly budgetChargedOnce: boolean;
  };
  readonly canary: (RateCount & { readonly healthy: boolean }) | null;
  readonly shed: (RateCount & { readonly fromCounter: number | null }) | null;
  readonly crashLooping: readonly string[];
  /** Off-edge services are reported on internal metrics only, never in the user-visible SLI. */
  readonly offEdgeServices: readonly string[];
}

const rateCount = (count: number, total: number): RateCount => ({
  count,
  total,
  rate: total > 0 ? count / total : null,
});

const sumMetric = (series: readonly MetricSeries[], name: string): number | null => {
  const matching = series.filter((s) => s.name === name);
  return matching.length ? matching.reduce((t, s) => t + s.value, 0) : null;
};

export function computeBlastRadius(
  requests: readonly RequestObservation[],
  series: readonly MetricSeries[],
  config: PlatformConfig,
): BlastRadius {
  const rules = buildExclusionRules(config.exclusions);
  const onEdge = new Set(config.edge.path);

  const firstAttempts = requests.filter((r) => r.attemptNumber <= 1);
  const reachedMesh = requests.filter((r) => !r.meshRejected);
  const eligible = requests.filter((r) => !rules.some((rule) => rule.matchesRequest(r)));
  const failedInMesh = reachedMesh.filter((r) => r.outcome === "error");

  const byService = new Map<string, number>();
  const byRoute = new Map<string, { failed: number; total: number }>();
  for (const r of reachedMesh) {
    const route = byRoute.get(r.route) ?? { failed: 0, total: 0 };
    route.total += 1;
    if (r.outcome === "error") {
      route.failed += 1;
      byService.set(r.service, (byService.get(r.service) ?? 0) + 1);
    }
    byRoute.set(r.route, route);
  }

  const canaryRows = firstAttempts.filter((r) => r.isCanary);
  const canaryFailed = canaryRows.filter((r) => r.outcome === "error").length;
  const shedRows = requests.filter((r) => r.meshRejected).length;
  const shedCounter = sumMetric(series, config.signals.localRateLimited);

  const upstream = sumMetric(series, config.signals.upstreamRequests);
  const retries = sumMetric(series, config.signals.upstreamRetries);
  const retryAttempts = requests.length - firstAttempts.length;
  const retryRuleActive = rules.some((rule) =>
    requests.some((r) => r.attemptNumber > 1 && rule.matchesRequest(r)),
  );

  const { crashloop } = config.signals;
  const crashLooping = series
    .filter(
      (s) => s.name === crashloop.metric && s.labels[crashloop.label] === crashloop.equals && s.value > 0,
    )
    .map((s) => s.labels[crashloop.subjectLabel] ?? s.id);

  return {
    affectedServices: [...byService.entries()]
      .map(([service, failedAttempts]) => ({ service, failedAttempts, onEdgePath: onEdge.has(service) }))
      .sort((a, b) => b.failedAttempts - a.failedAttempts),
    affectedRoutes: [...byRoute.entries()]
      .filter(([, r]) => r.failed > 0)
      .map(([route, r]) => ({ route, ...r, errorRate: r.failed / r.total }))
      .sort((a, b) => b.failed - a.failed),
    userVisible: rateCount(eligible.filter((r) => r.outcome === "error").length, eligible.length),
    internal: rateCount(failedInMesh.length, reachedMesh.length),
    retry: {
      retryAttempts,
      amplificationFromRequests: firstAttempts.length ? requests.length / firstAttempts.length : null,
      amplificationFromCounters:
        upstream !== null && retries !== null && upstream > retries ? upstream / (upstream - retries) : null,
      budgetChargedOnce: retryAttempts === 0 || retryRuleActive,
    },
    canary: canaryRows.length
      ? {
          ...rateCount(canaryFailed, canaryRows.length),
          healthy: canaryFailed / canaryRows.length < config.severity.canaryUnhealthyErrorRate,
        }
      : null,
    shed:
      shedRows || shedCounter ? { ...rateCount(shedRows, requests.length), fromCounter: shedCounter } : null,
    crashLooping,
    offEdgeServices: config.edge.offEdge,
  };
}
