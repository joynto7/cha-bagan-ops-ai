/**
 * Collection-pipeline checks (R7): the platform notices faults in its own telemetry before it trusts
 * that telemetry as evidence. Pure functions over what the backends returned; thresholds come from
 * config. Each finding explains itself and names the records behind it.
 *
 * Signatures:
 * - broken traceparent: a span that should continue a caller's trace starts a new one instead
 *   (a SERVER span of a non-entry service with no parent), so caller and callee no longer join;
 * - split tail sampler: two samplers decided on halves of one trace, so kept traces lack spans
 *   their own spans point at (a parent id that is not in the trace) — partial traces;
 * - dropped exemplars: errors were counted but too few error samples carry an exemplar trace id;
 * - collection gap: samples stop for longer than the expected interval (e.g. a Collector outage).
 */
import type { TraceSpan } from "../model/observations.js";

export interface PipelineThresholds {
  readonly maxOrphanRootRatio: number;
  readonly maxPartialTraceRatio: number;
  readonly minExemplarCoverage: number;
  readonly expectedIntervalSeconds: number;
  /** A gap counts when samples stop for more than this many expected intervals. */
  readonly gapIntervals: number;
}

export type PipelineFaultKind =
  "broken_traceparent" | "split_tail_sampler" | "dropped_exemplars" | "collection_gap";

export interface PipelineFinding {
  readonly kind: PipelineFaultKind;
  readonly detected: boolean;
  readonly measured: number;
  readonly threshold: number;
  readonly detail: string;
  readonly evidence: readonly string[]; // trace ids, span ids or interval labels
}

const ratio = (n: number, d: number) => (d === 0 ? 0 : n / d);
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

/** Broken context propagation: SERVER spans of services that are always called by another service, arriving as roots. */
export function checkTraceparent(
  spans: readonly TraceSpan[],
  entryServices: readonly string[],
  t: PipelineThresholds,
): PipelineFinding {
  const servers = spans.filter((s) => s.spanKind === "SERVER" && !entryServices.includes(s.service));
  const orphans = servers.filter((s) => s.parentSpanId === null);
  const measured = ratio(orphans.length, servers.length);
  const detected = servers.length > 0 && measured > t.maxOrphanRootRatio;
  return {
    kind: "broken_traceparent",
    detected,
    measured,
    threshold: t.maxOrphanRootRatio,
    detail: `${orphans.length}/${servers.length} downstream SERVER spans (${pct(measured)}) start a new trace instead of continuing the caller's; limit ${pct(t.maxOrphanRootRatio)}${detected ? " — traceparent is being lost between services; caller/callee joins by trace_id are unreliable" : ""}`,
    evidence: orphans.slice(0, 10).map((s) => s.traceId),
  };
}

/** Partial traces: a kept trace whose spans point at parents that are not in it. */
export function checkPartialTraces(spans: readonly TraceSpan[], t: PipelineThresholds): PipelineFinding {
  const byTrace = new Map<string, TraceSpan[]>();
  for (const s of spans) byTrace.set(s.traceId, [...(byTrace.get(s.traceId) ?? []), s]);
  const partial: string[] = [];
  for (const [traceId, members] of byTrace) {
    const ids = new Set(members.map((s) => s.spanId));
    if (members.some((s) => s.parentSpanId !== null && !ids.has(s.parentSpanId))) partial.push(traceId);
  }
  const measured = ratio(partial.length, byTrace.size);
  const detected = byTrace.size > 0 && measured > t.maxPartialTraceRatio;
  return {
    kind: "split_tail_sampler",
    detected,
    measured,
    threshold: t.maxPartialTraceRatio,
    detail: `${partial.length}/${byTrace.size} traces (${pct(measured)}) are missing spans their own spans reference; limit ${pct(t.maxPartialTraceRatio)}${detected ? " — tail-sampling decisions are being made on split traces (more than one sampler per trace)" : ""}`,
    evidence: partial.slice(0, 10),
  };
}

/** Exemplar coverage: how many error observations still carry a trace id that links them to a trace. */
export function checkExemplars(
  errorSamples: number,
  exemplarsWithTrace: number,
  t: PipelineThresholds,
): PipelineFinding {
  const measured = ratio(exemplarsWithTrace, errorSamples);
  const detected = errorSamples > 0 && measured < t.minExemplarCoverage;
  return {
    kind: "dropped_exemplars",
    detected,
    measured,
    threshold: t.minExemplarCoverage,
    detail: `${exemplarsWithTrace} exemplars with a trace id for ${errorSamples} error samples (coverage ${pct(measured)}); minimum ${pct(t.minExemplarCoverage)}${detected ? " — exemplars are being dropped; metric→trace joins fall back to time-window matching" : ""}`,
    evidence: [],
  };
}

export interface Gap {
  readonly from: string;
  readonly to: string;
  readonly seconds: number;
}

/** Gaps in a sample stream (ISO timestamps, any order). */
export function findGaps(timestamps: readonly string[], t: PipelineThresholds): Gap[] {
  const ms = [...timestamps].map((x) => Date.parse(x)).sort((a, b) => a - b);
  const limit = t.expectedIntervalSeconds * t.gapIntervals * 1000;
  const gaps: Gap[] = [];
  for (let i = 1; i < ms.length; i++) {
    const d = ms[i]! - ms[i - 1]!;
    if (d > limit)
      gaps.push({
        from: new Date(ms[i - 1]!).toISOString(),
        to: new Date(ms[i]!).toISOString(),
        seconds: Math.round(d / 1000),
      });
  }
  return gaps;
}

export function checkGaps(timestamps: readonly string[], t: PipelineThresholds): PipelineFinding {
  const gaps = findGaps(timestamps, t);
  const longest = gaps.reduce((m, g) => Math.max(m, g.seconds), 0);
  return {
    kind: "collection_gap",
    detected: gaps.length > 0,
    measured: longest,
    threshold: t.expectedIntervalSeconds * t.gapIntervals,
    detail:
      gaps.length === 0
        ? `no gap longer than ${t.expectedIntervalSeconds * t.gapIntervals}s in ${timestamps.length} samples`
        : `${gaps.length} gap(s), longest ${longest}s — data in these intervals is missing, not zero; rates across them are computed from cumulative counters, so nothing is counted twice when collection resumes`,
    evidence: gaps.map((g) => `${g.from}..${g.to}`),
  };
}

/**
 * Counts over a gap from a cumulative counter: the increase between the last sample before and the
 * first sample after a gap. Re-sent or duplicated samples carry the same cumulative value, so they add
 * nothing; a reset (value goes down) restarts from zero as in Prometheus `increase()`.
 */
export function cumulativeIncrease(samples: readonly { at: string; value: number }[]): number {
  const sorted = [...samples].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  let total = 0;
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!.value;
    const cur = sorted[i]!.value;
    total += cur >= prev ? cur - prev : cur;
  }
  return total;
}
