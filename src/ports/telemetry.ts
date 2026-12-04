/** Driven telemetry ports. Each ships a fixture adapter (CP0+) and one free local live adapter (CP6). */
import type { LogLine, MetricSeries, TraceSpan } from "../core/index.js";

export interface TimeRange {
  readonly from: string; // ISO-8601 UTC
  readonly to: string;
}

/** Every answer says where it came from so evidence links can open the real query (R9). */
export interface QueryProvenance {
  readonly adapter: string;
  readonly query: string; // PromQL / LogQL / TraceQL or the fixture selector used
  readonly degraded: boolean; // true when served from a fallback path or partial data
}

export interface QueryResult<T> {
  readonly items: readonly T[];
  readonly provenance: QueryProvenance;
}

export interface MetricsQuery {
  series(
    name: string,
    labels: Readonly<Record<string, string>>,
    range: TimeRange,
  ): Promise<QueryResult<MetricSeries>>;
}

export interface LogQuery {
  lines(service: string, range: TimeRange, contains?: string): Promise<QueryResult<LogLine>>;
}

export interface TraceQuery {
  spans(range: TimeRange, filter: { service?: string; traceId?: string }): Promise<QueryResult<TraceSpan>>;
}
