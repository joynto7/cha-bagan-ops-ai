import { describe, expect, it } from "vitest";
import {
  checkExemplars,
  checkGaps,
  checkPartialTraces,
  checkTraceparent,
  cumulativeIncrease,
  type PipelineThresholds,
} from "../../src/core/collect/pipeline-checks.js";
import type { TraceSpan } from "../../src/core/index.js";

const t: PipelineThresholds = {
  maxOrphanRootRatio: 0.05,
  maxPartialTraceRatio: 0.05,
  minExemplarCoverage: 0.5,
  expectedIntervalSeconds: 5,
  gapIntervals: 3,
};

let n = 0;
const span = (
  traceId: string,
  service: string,
  kind: TraceSpan["spanKind"],
  parent: string | null,
  id = `s${n++}`,
): TraceSpan => ({
  id,
  traceId,
  spanId: id,
  parentSpanId: parent,
  service,
  spanKind: kind,
  statusCode: 200,
  attributes: {},
});

/** gateway-edge SERVER → CLIENT → payments-api SERVER, all in one trace. */
const healthy = (traceId: string) => {
  const root = span(traceId, "gateway-edge", "SERVER", null);
  const client = span(traceId, "gateway-edge", "CLIENT", root.spanId);
  return [root, client, span(traceId, "payments-api", "SERVER", client.spanId)];
};

describe("collection pipeline checks (R7)", () => {
  it("healthy traces raise nothing", () => {
    const spans = Array.from({ length: 20 }, (_, i) => healthy(`t${i}`)).flat();
    expect(checkTraceparent(spans, ["gateway-edge"], t).detected).toBe(false);
    expect(checkPartialTraces(spans, t).detected).toBe(false);
  });

  it("detects a broken traceparent: downstream SERVER spans start new traces", () => {
    const spans = Array.from({ length: 10 }, (_, i) => {
      const [root, client] = healthy(`t${i}`);
      return [root!, client!, span(`new${i}`, "payments-api", "SERVER", null)];
    }).flat();
    const f = checkTraceparent(spans, ["gateway-edge"], t);
    expect(f.detected).toBe(true);
    expect(f.measured).toBe(1);
    expect(f.evidence).toHaveLength(10);
    // The entry service legitimately starts traces, so it is never counted.
    expect(
      checkTraceparent(
        spans.filter((s) => s.service === "gateway-edge"),
        ["gateway-edge"],
        t,
      ).detected,
    ).toBe(false);
  });

  it("detects a split tail sampler: kept traces miss spans their spans reference", () => {
    const whole = Array.from({ length: 5 }, (_, i) => healthy(`w${i}`)).flat();
    // Only the downstream half survived for these traces (the other sampler dropped the root side).
    const halves = Array.from({ length: 5 }, (_, i) => healthy(`h${i}`)[2]!);
    const f = checkPartialTraces([...whole, ...halves], t);
    expect(f.detected).toBe(true);
    expect(f.measured).toBeCloseTo(0.5);
  });

  it("detects dropped exemplars from low coverage, and not when there were no errors", () => {
    expect(checkExemplars(100, 10, t).detected).toBe(true);
    expect(checkExemplars(100, 80, t).detected).toBe(false);
    expect(checkExemplars(0, 0, t).detected).toBe(false);
  });

  it("finds a 90 s collection gap and nothing in a steady stream", () => {
    const at = (s: number) => new Date(Date.UTC(2026, 11, 5, 0, 0, s)).toISOString();
    const steady = Array.from({ length: 30 }, (_, i) => at(i * 5));
    expect(checkGaps(steady, t).detected).toBe(false);
    const gap = [...steady.slice(0, 10), ...Array.from({ length: 10 }, (_, i) => at(45 + 90 + i * 5))];
    const f = checkGaps(gap, t);
    expect(f.detected).toBe(true);
    expect(f.measured).toBe(90);
  });

  it("counts a cumulative counter once across a gap, re-sent samples and a reset", () => {
    const s = (sec: number, value: number) => ({ at: new Date(sec * 1000).toISOString(), value });
    // 0 → 100 before the outage; a duplicate re-send of 100; 190 after the gap; then a restart from 0 to 30.
    expect(cumulativeIncrease([s(0, 0), s(5, 100), s(6, 100), s(100, 190), s(105, 0), s(110, 30)])).toBe(220);
  });
});
