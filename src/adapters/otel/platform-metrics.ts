/**
 * The platform's own metrics (R13, §14B dashboard): HTTP rate/latency per instance, burn per service
 * from open incidents, worker heartbeat age, outbox depth/age, action outcomes, alert thresholds
 * (exported from config so Prometheus rules follow config), LLM calls and self-heal reverts.
 */
import type { PlatformConfig } from "../../core/index.js";
import type { IncidentRepository } from "../../app/repositories.js";
import type { PgPlatformState } from "../postgres/platform.js";
import { Registry } from "./metrics.js";
import type { MetaSettings } from "../live/settings.js";

export function createPlatformMetrics() {
  const registry = new Registry();
  return {
    registry,
    httpRequests: registry.counter(
      "chabagan_http_requests_total",
      "API requests by route, method and status code",
    ),
    httpDuration: registry.histogram("chabagan_http_request_duration_seconds", "API request latency"),
    llmCalls: registry.counter(
      "chabagan_llm_calls_total",
      "Reasoning calls by adapter, operation and outcome",
    ),
    toolCalls: registry.counter(
      "chabagan_tool_calls_total",
      "Remediation tool calls by operation and outcome",
    ),
    actions: registry.counter(
      "chabagan_actions_total",
      "Outbox jobs applied by the worker, by kind and result",
    ),
    selfHealReverts: registry.counter(
      "chabagan_selfheal_reverts_total",
      "Platform actions reverted by a self-healing (GitOps) controller",
    ),
    exportBuffered: registry.gauge(
      "chabagan_otel_export_buffered",
      "Self-telemetry items waiting for the Collector",
    ),
    exportDropped: registry.gauge(
      "chabagan_otel_export_dropped",
      "Self-telemetry items dropped while the Collector was down",
    ),
    collectorReachable: registry.gauge(
      "chabagan_otel_collector_reachable",
      "1 when the last OTLP export succeeded",
    ),
  };
}

export type PlatformMetrics = ReturnType<typeof createPlatformMetrics>;

/** Scrape-time gauges read from the shared store and config (API instances only). */
export function registerStoreGauges(
  m: PlatformMetrics,
  deps: {
    incidents: IncidentRepository;
    state: PgPlatformState;
    config: () => PlatformConfig;
    meta: () => MetaSettings;
  },
) {
  const burn = m.registry.gauge(
    "chabagan_slo_burn_rate",
    "Burn rate of open incidents per service, tier and window",
  );
  const objective = m.registry.gauge("chabagan_slo_objective", "SLO objective per service (config)");
  const pageThreshold = m.registry.gauge(
    "chabagan_slo_page_burn_threshold",
    "Burn threshold of the first page tier (config)",
  );
  const openIncidents = m.registry.gauge("chabagan_open_incidents", "Incidents not yet resolved");
  const heartbeatAge = m.registry.gauge(
    "chabagan_worker_heartbeat_age_seconds",
    "Seconds since the freshest worker heartbeat",
  );
  const stallThreshold = m.registry.gauge(
    "chabagan_worker_stall_threshold_seconds",
    "Worker stall threshold (config)",
  );
  const queueDepth = m.registry.gauge("chabagan_outbox_depth", "Pending outbox jobs");
  const queueAge = m.registry.gauge(
    "chabagan_outbox_oldest_age_seconds",
    "Age of the oldest pending outbox job",
  );
  const queueAgeThreshold = m.registry.gauge(
    "chabagan_outbox_age_threshold_seconds",
    "Queue-age threshold (config)",
  );
  const outcomes = m.registry.gauge("chabagan_outbox_jobs", "Outbox jobs by final state (shared store)");

  m.registry.onCollect(async () => {
    const c = deps.config();
    const page = [...c.burnLadder.tiers]
      .filter((t) => t.action === "page")
      .sort((a, b) => a.tier - b.tier)[0];
    if (page) pageThreshold.set(page.burnRate);
    for (const service of [...c.edge.path, ...c.edge.offEdge])
      objective.set(c.slo.services[service]?.objective ?? c.slo.defaults.objective, { slo_service: service });
    const open = (await deps.incidents.list()).filter((i) => i.status !== "RESOLVED");
    openIncidents.set(open.length);
    burn.reset();
    // A zero baseline keeps the series alive when nothing is open; a resolved incident's series
    // disappears from the scrape (marked stale), so its page alert clears.
    for (const t of c.burnLadder.tiers)
      for (const w of ["long", "short"] as const)
        burn.set(0, { service: c.edge.measuredAt, incident: "none", tier: String(t.tier), window: w });
    for (const i of open) {
      for (const t of i.assessment.ladder.tiers) {
        for (const [w, wb] of [
          ["long", t.long],
          ["short", t.short],
        ] as const) {
          burn.set(wb.burnRate, {
            service: c.edge.measuredAt,
            incident: i.id,
            tier: String(t.tier),
            window: w,
          });
        }
      }
    }
  });
  m.registry.onCollect(async () => {
    const meta = deps.meta();
    stallThreshold.set(meta.workerStallSeconds);
    queueAgeThreshold.set(meta.outboxAgeSeconds);
    const hb = await deps.state.latestHeartbeat();
    // No worker ever seen counts as stalled since forever (the alert fires, never silently passes).
    heartbeatAge.set(hb ? hb.ageSeconds : 1e9);
    const q = await deps.state.outboxStats();
    queueDepth.set(q.depth);
    queueAge.set(q.oldestAgeSeconds);
    outcomes.set(q.succeeded, { state: "succeeded" });
    outcomes.set(q.failed, { state: "failed" });
    outcomes.set(q.retrying, { state: "retrying" });
  });
}
