/**
 * Inspects the live collection pipeline (R7) with the core checks: broken traceparent, split tail
 * sampler, dropped exemplars and collection gaps, over the simulated mesh's telemetry in a window.
 * Every query it runs is returned, so a judge can open it in Prometheus / Tempo.
 */
import {
  checkExemplars,
  checkGaps,
  checkPartialTraces,
  checkTraceparent,
  type PipelineFinding,
} from "../../core/collect/pipeline-checks.js";
import type { TimeRange } from "../../ports/telemetry.js";
import type { TelemetryRouter } from "./router.js";
import type { TelemetrySettings } from "./settings.js";

export interface PipelineReport {
  readonly run: string | null;
  readonly range: TimeRange;
  readonly measuredAt: string;
  readonly label: "measured";
  readonly findings: readonly PipelineFinding[];
  readonly queries: readonly { readonly backend: string; readonly query: string }[];
  readonly sampledTraces: number;
  readonly errors: readonly string[];
}

export async function inspectPipeline(
  router: TelemetryRouter,
  settings: TelemetrySettings,
  range: TimeRange,
  options: { run?: string; maxTraces?: number } = {},
): Promise<PipelineReport> {
  const maxTraces = options.maxTraces ?? 25;
  // Scope to one emitter run when given, so baseline traffic cannot mask (or fake) a fault.
  const run = options.run && /^[0-9a-f]{1,32}$/.test(options.run) ? options.run : null;
  const entry = settings.entryServices[0] ?? "";
  const { prometheus, tempo } = router.live();
  const t = settings.thresholds;
  const findings: PipelineFinding[] = [];
  const queries: { backend: string; query: string }[] = [];
  const errors: string[] = [];
  const span = Math.max(60, Math.round((Date.parse(range.to) - Date.parse(range.from)) / 1000));

  // Traces: a bounded sample of the mesh's traces.
  let sampled = 0;
  try {
    const traceql = run ? `{ resource.mesh.run = "${run}" }` : "{ resource.mesh.simulated = true }";
    queries.push({ backend: "tempo", query: traceql });
    const ids = await tempo.search(traceql, range, maxTraces);
    const spans = (await Promise.all(ids.map((id) => tempo.trace(id).catch(() => [])))).flat();
    sampled = ids.length;
    findings.push(checkTraceparent(spans, settings.entryServices, t), checkPartialTraces(spans, t));
  } catch (err) {
    errors.push(`traces: ${(err as Error).message}`);
  }

  // Exemplars: error observations vs exemplars that still carry a trace id.
  try {
    // Errors and exemplars at the entry service only: one error observation per failed request.
    const sel = `service_name="${entry}",http_response_status_code=~"5.."${run ? `,mesh_run="${run}"` : ""}`;
    const errorsQuery = `sum(increase(mesh_request_duration_seconds_count{${sel}}[${span}s]))`;
    const exemplarQuery = `mesh_request_duration_seconds_bucket{${sel}}`;
    queries.push(
      { backend: "prometheus", query: errorsQuery },
      { backend: "prometheus (exemplars)", query: exemplarQuery },
    );
    const errorCount = Math.round((await prometheus.instant(errorsQuery))[0]?.value ?? 0);
    const exemplars = await prometheus.exemplars(exemplarQuery, range);
    const withTrace = new Set(
      exemplars.flatMap((s) =>
        s.exemplars.filter((e) => e.labels["trace_id"]).map((e) => e.labels["trace_id"]!),
      ),
    ).size;
    findings.push(checkExemplars(Number.isFinite(errorCount) ? errorCount : 0, withTrace, t));
  } catch (err) {
    errors.push(`exemplars: ${(err as Error).message}`);
  }

  // Gaps: the platform's own scrape stream (`up` from the Collector's prometheus receiver).
  try {
    // timestamp() returns when each sample was really taken; lookback would otherwise hide a gap.
    const gapQuery = `max(timestamp(up{job="chabagan-api"}))`;
    queries.push({ backend: "prometheus", query: gapQuery });
    const series = await prometheus.rangeQuery(gapQuery, range, t.expectedIntervalSeconds);
    const taken = new Set((series[0]?.values ?? []).map(([, v]) => Math.round(Number(v))));
    const stamps = [...taken].map((s) => new Date(s * 1000).toISOString());
    findings.push(checkGaps(stamps, t));
  } catch (err) {
    errors.push(`gaps: ${(err as Error).message}`);
  }

  return {
    run,
    range,
    measuredAt: new Date().toISOString(),
    label: "measured",
    findings,
    queries,
    sampledTraces: sampled,
    errors,
  };
}
