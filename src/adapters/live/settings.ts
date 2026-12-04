/**
 * `telemetry:` and `meta:` sections of config/platform.yaml (CP6). Parsed here, in the adapter layer,
 * so the core config model stays unchanged. Read on every use, so a config reload hot-swaps the
 * telemetry adapter and moves thresholds without a restart.
 */
import { z } from "zod";
import { parseDuration } from "../../core/duration.js";
import type { PipelineThresholds } from "../../core/collect/pipeline-checks.js";

const Url = z.string().url();

const TelemetrySchema = z.object({
  adapter: z.enum(["fixture", "live"]),
  live: z.object({
    prometheus_url: Url,
    loki_url: Url,
    tempo_url: Url,
    collector_health_url: Url,
    timeout: z.string(),
    max_queries_per_minute: z.number().int().positive(),
  }),
  pipeline_checks: z.object({
    entry_services: z.array(z.string().min(1)).min(1),
    max_orphan_root_ratio: z.number().min(0).max(1),
    max_partial_trace_ratio: z.number().min(0).max(1),
    min_exemplar_coverage: z.number().min(0).max(1),
    expected_scrape_interval: z.string(),
    gap_intervals: z.number().positive(),
  }),
});

const MetaSchema = z.object({
  worker_stall_after: z.string(),
  outbox_age_alert_after: z.string(),
  dependency_probe_timeout: z.string(),
});

export interface TelemetrySettings {
  readonly adapter: "fixture" | "live";
  readonly prometheusUrl: string;
  readonly lokiUrl: string;
  readonly tempoUrl: string;
  readonly collectorHealthUrl: string;
  readonly timeoutMs: number;
  readonly maxQueriesPerMinute: number;
  readonly entryServices: readonly string[];
  readonly thresholds: PipelineThresholds;
}

export interface MetaSettings {
  readonly workerStallSeconds: number;
  readonly outboxAgeSeconds: number;
  readonly probeTimeoutMs: number;
}

export function telemetrySettings(raw: Record<string, unknown>): TelemetrySettings {
  const t = TelemetrySchema.parse(raw["telemetry"]);
  return {
    adapter: t.adapter,
    prometheusUrl: t.live.prometheus_url.replace(/\/$/, ""),
    lokiUrl: t.live.loki_url.replace(/\/$/, ""),
    tempoUrl: t.live.tempo_url.replace(/\/$/, ""),
    collectorHealthUrl: t.live.collector_health_url,
    timeoutMs: parseDuration(t.live.timeout) * 1000,
    maxQueriesPerMinute: t.live.max_queries_per_minute,
    entryServices: t.pipeline_checks.entry_services,
    thresholds: {
      maxOrphanRootRatio: t.pipeline_checks.max_orphan_root_ratio,
      maxPartialTraceRatio: t.pipeline_checks.max_partial_trace_ratio,
      minExemplarCoverage: t.pipeline_checks.min_exemplar_coverage,
      expectedIntervalSeconds: parseDuration(t.pipeline_checks.expected_scrape_interval),
      gapIntervals: t.pipeline_checks.gap_intervals,
    },
  };
}

export function metaSettings(raw: Record<string, unknown>): MetaSettings {
  const m = MetaSchema.parse(raw["meta"]);
  return {
    workerStallSeconds: parseDuration(m.worker_stall_after),
    outboxAgeSeconds: parseDuration(m.outbox_age_alert_after),
    probeTimeoutMs: parseDuration(m.dependency_probe_timeout) * 1000,
  };
}
