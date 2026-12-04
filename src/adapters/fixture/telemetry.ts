/**
 * Fixture-backed telemetry adapters: MetricsQuery, LogQuery, TraceQuery and ChangeEvent served from
 * one replayed ObservationSet. Every answer carries provenance so evidence links can show the query.
 */
import type {
  ConfigRevision,
  GitOpsController,
  LogLine,
  MetricSeries,
  ObservationSet,
  TraceSpan,
} from "../../core/index.js";
import type { ChangeEvent } from "../../ports/change-event.js";
import type { LogQuery, MetricsQuery, QueryResult, TimeRange, TraceQuery } from "../../ports/telemetry.js";

const ADAPTER = "fixture";

const overlaps = (start: string, end: string, range: TimeRange) =>
  Date.parse(start) <= Date.parse(range.to) && Date.parse(end) >= Date.parse(range.from);
const within = (at: string, range: TimeRange) =>
  Date.parse(at) >= Date.parse(range.from) && Date.parse(at) <= Date.parse(range.to);
const selector = (labels: Readonly<Record<string, string>>) =>
  Object.entries(labels)
    .map(([k, v]) => `${k}="${v}"`)
    .join(",");

export class FixtureTelemetry implements MetricsQuery, LogQuery, TraceQuery, ChangeEvent {
  constructor(private readonly set: ObservationSet) {}

  private result<T>(items: readonly T[], query: string): QueryResult<T> {
    return {
      items,
      provenance: { adapter: ADAPTER, query: `scenario-${this.set.scenarioId} ${query}`, degraded: false },
    };
  }

  async series(
    name: string,
    labels: Readonly<Record<string, string>>,
    range: TimeRange,
  ): Promise<QueryResult<MetricSeries>> {
    const items = this.set.metrics.filter(
      (m) =>
        m.name === name &&
        Object.entries(labels).every(([k, v]) => m.labels[k] === v) &&
        overlaps(m.windowStart, m.windowEnd, range),
    );
    return this.result(items, `${name}{${selector(labels)}}`);
  }

  async lines(service: string, range: TimeRange, contains?: string): Promise<QueryResult<LogLine>> {
    const items = this.set.logs.filter(
      (l) =>
        l.service === service && within(l.timestamp, range) && (!contains || l.message.includes(contains)),
    );
    return this.result(items, `{service="${service}"}${contains ? ` |= "${contains}"` : ""}`);
  }

  async spans(
    _range: TimeRange,
    filter: { service?: string; traceId?: string },
  ): Promise<QueryResult<TraceSpan>> {
    // Fixture spans carry no timestamps; every span belongs to the scenario window.
    const items = this.set.spans.filter(
      (s) =>
        (!filter.service || s.service === filter.service) &&
        (!filter.traceId || s.traceId === filter.traceId),
    );
    return this.result(items, `{${selector({ ...filter } as Record<string, string>)}}`);
  }

  async revisions(
    range: TimeRange,
    filter: { repository?: string; objectName?: string } = {},
  ): Promise<readonly ConfigRevision[]> {
    return this.set.revisions.filter(
      (r) =>
        Date.parse(r.committedAt) <= Date.parse(range.to) &&
        (!filter.repository || r.repository === filter.repository) &&
        (!filter.objectName || r.objectName === filter.objectName),
    );
  }

  async controllers(): Promise<readonly GitOpsController[]> {
    return this.set.controllers;
  }
}
