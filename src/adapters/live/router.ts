/**
 * Telemetry router (R7/R9, 14C): the MetricsQuery / LogQuery / TraceQuery the platform uses.
 * - `telemetry.adapter` in config/platform.yaml picks fixture or live, read on every call, so a config
 *   reload hot-swaps the adapter with no restart.
 * - Live is the preferred path; the stored replay (fixture) is an independent backup path. When the
 *   live backend fails, the backup answers automatically and the answer is labelled degraded.
 * - When both paths fail, TelemetryUnavailableError tells callers to stay read-only.
 */
import type { ObservationSet } from "../../core/index.js";
import type { LogQuery, MetricsQuery, QueryResult, TimeRange, TraceQuery } from "../../ports/telemetry.js";
import { FixtureTelemetry } from "../fixture/telemetry.js";
import { QueryBudget } from "./http.js";
import { LokiLogs } from "./loki.js";
import { PrometheusMetrics } from "./prometheus.js";
import type { TelemetrySettings } from "./settings.js";
import { TempoTraces } from "./tempo.js";

export class TelemetryUnavailableError extends Error {
  constructor(readonly reasons: readonly string[]) {
    super(`no telemetry path answered: ${reasons.join("; ")}`);
  }
}

export interface LiveBackends {
  readonly prometheus: PrometheusMetrics;
  readonly loki: LokiLogs;
  readonly tempo: TempoTraces;
  readonly budget: QueryBudget;
}

export interface FailoverEvent {
  readonly at: string;
  readonly signal: "metrics" | "logs" | "traces";
  readonly reason: string;
  readonly servedBy: "backup" | "none";
}

export class TelemetryRouter {
  private cache: { key: string; live: LiveBackends } | null = null;
  private readonly events: FailoverEvent[] = [];
  readonly budget: QueryBudget;

  constructor(private readonly settings: () => TelemetrySettings) {
    this.budget = new QueryBudget(() => this.settings().maxQueriesPerMinute);
  }

  /** The live backends for the current settings (rebuilt when the URLs change). */
  live(): LiveBackends {
    const s = this.settings();
    const key = [s.prometheusUrl, s.lokiUrl, s.tempoUrl, s.timeoutMs].join("|");
    if (this.cache?.key !== key) {
      this.cache = {
        key,
        live: {
          prometheus: new PrometheusMetrics(s.prometheusUrl, s.timeoutMs, this.budget),
          loki: new LokiLogs(s.lokiUrl, s.timeoutMs, this.budget),
          tempo: new TempoTraces(s.tempoUrl, s.timeoutMs, this.budget),
          budget: this.budget,
        },
      };
    }
    return this.cache.live;
  }

  adapter() {
    return this.settings().adapter;
  }

  recentFailovers(): readonly FailoverEvent[] {
    return this.events.slice(-20);
  }

  /** Ports bound to one scenario's stored replay as the backup path (null: no backup available). */
  ports(backup: ObservationSet | null): MetricsQuery & LogQuery & TraceQuery {
    const fixture = backup ? new FixtureTelemetry(backup) : null;
    return {
      series: (name, labels, range) =>
        this.route(
          "metrics",
          () => this.live().prometheus.series(name, labels, range),
          fixture && (() => fixture.series(name, labels, range)),
        ),
      lines: (service, range, contains) =>
        this.route(
          "logs",
          () => this.live().loki.lines(service, range, contains),
          fixture && (() => fixture.lines(service, range, contains)),
        ),
      spans: (range: TimeRange, filter) =>
        this.route(
          "traces",
          () => this.live().tempo.spans(range, filter),
          fixture && (() => fixture.spans(range, filter)),
        ),
    };
  }

  private async route<T>(
    signal: FailoverEvent["signal"],
    live: () => Promise<QueryResult<T>>,
    backup: (() => Promise<QueryResult<T>>) | null,
  ): Promise<QueryResult<T>> {
    if (this.adapter() === "fixture") {
      if (!backup)
        throw new TelemetryUnavailableError(["adapter is fixture and no replay is stored for this scenario"]);
      return backup();
    }
    try {
      return await live();
    } catch (err) {
      const reason = (err as Error).message;
      this.events.push({
        at: new Date().toISOString(),
        signal,
        reason,
        servedBy: backup ? "backup" : "none",
      });
      if (this.events.length > 100) this.events.shift();
      if (!backup) throw new TelemetryUnavailableError([`${signal}: ${reason}`, "no backup path"]);
      const r = await backup();
      return {
        items: r.items,
        provenance: {
          adapter: `${r.provenance.adapter} (backup: live ${signal} failed — ${reason})`,
          query: r.provenance.query,
          degraded: true,
        },
      };
    }
  }
}
