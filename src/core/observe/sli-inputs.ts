/**
 * Build SLIs from raw counters (R8): availability (total − errors) and latency (histogram bucket ≤ threshold),
 * for the aggregate or per value of a slicing label (merchant, route). Metric and label names come from
 * configuration; slice values are discovered from the data, never listed in code.
 */
import { sloFor, type PlatformConfig } from "../model/config.js";
import type { CounterReset, CounterSeries, Steps } from "./counters.js";
import { increases, sumSteps } from "./counters.js";
import type { SliDefinition } from "./export.js";
import type { SliInput } from "./slo-eval.js";

export interface BuiltSlis {
  readonly inputs: readonly SliInput[];
  readonly definitions: readonly SliDefinition[];
}

export function buildSlis(
  counters: readonly CounterSeries[],
  config: PlatformConfig,
  sliceLabel: string | null,
): BuiltSlis {
  const totalName = config.sli.totalMetric;
  const errorName = config.sli.errorsMetric;
  const bucketName = config.observe.latency.bucketMetric;
  const le = config.observe.latency.thresholdLe;
  const totals = counters.filter((c) => c.name === totalName);
  if (totals.length === 0) return { inputs: [], definitions: [] };
  const start = totals[0]!.start;
  const stepSeconds = totals[0]!.stepSeconds;
  const subjectService = totals[0]!.labels[config.sli.serviceLabel] ?? config.edge.measuredAt;
  const objective = sloFor(config, subjectService).objective;

  const slices: (string | null)[] = sliceLabel
    ? [...new Set(totals.map((t) => t.labels[sliceLabel]).filter((v): v is string => v !== undefined))].sort()
    : [null];

  const inputs: SliInput[] = [];
  const definitions: SliDefinition[] = [];
  for (const slice of slices) {
    const inSlice = (c: CounterSeries) =>
      slice === null || (sliceLabel !== null && c.labels[sliceLabel] === slice);
    const pick = (name: string, extra?: (c: CounterSeries) => boolean) =>
      counters.filter((c) => c.name === name && inSlice(c) && (extra ? extra(c) : true));
    const resets: CounterReset[] = [];
    const sum = (series: readonly CounterSeries[]): Steps =>
      sumSteps(
        series.map((s) => {
          const r = increases(s);
          resets.push(...r.resets);
          return r.steps;
        }),
      );
    const total = sum(pick(totalName));
    const errors = pick(errorName);
    const buckets = pick(bucketName, (c) => c.labels["le"] === le);
    const subject = slice === null ? subjectService : `${sliceLabel}=${slice}`;
    const id = slice === null ? subjectService : `${subjectService}/${sliceLabel}=${slice}`;
    const matcher = slice === null ? "" : `${sliceLabel}="${slice}"`;
    const selector = (name: string, more = "") => `${name}{${[matcher, more].filter(Boolean).join(",")}}`;

    if (errors.length > 0) {
      const bad = sum(errors);
      const good: Steps = total.map((t, i) => {
        const b = bad[i];
        return t === null || b === null || b === undefined ? null : Math.max(0, t - b);
      });
      inputs.push({
        id: `${id}:availability`,
        kind: "availability",
        subject,
        objective,
        start,
        stepSeconds,
        good,
        total,
        resets: dedupe(resets),
      });
      definitions.push({
        id: `${id}:availability`,
        kind: "availability",
        subject,
        objective,
        totalSelector: selector(totalName),
        goodSelector: null,
        badSelector: selector(errorName),
      });
    }
    if (buckets.length > 0) {
      const good = sum(buckets);
      inputs.push({
        id: `${id}:latency`,
        kind: "latency",
        subject,
        objective: config.observe.latency.objective,
        start,
        stepSeconds,
        good,
        total,
        resets: dedupe(resets),
      });
      definitions.push({
        id: `${id}:latency`,
        kind: "latency",
        subject,
        objective: config.observe.latency.objective,
        totalSelector: selector(totalName),
        goodSelector: selector(bucketName, `le="${le}"`),
        badSelector: null,
      });
    }
  }
  return { inputs, definitions };
}

function dedupe(resets: readonly CounterReset[]): CounterReset[] {
  const seen = new Set<string>();
  return resets.filter((r) => (seen.has(r.at) ? false : (seen.add(r.at), true)));
}
