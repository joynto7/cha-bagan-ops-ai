/**
 * Anti-Corruption Layer for the shipped compact fixture format (statement Appendix A.2).
 * Everything crossing this boundary is validated with zod and translated into domain records:
 *  - request ids are DERIVED (REQ- + 1-based row index, 5 digits) and never read from the file;
 *  - timestamps are offsets from window.start and are normalised to UTC ISO-8601;
 *  - snake_case vendor fields become the core model's camelCase fields.
 * Unknown/extra fields are tolerated (forward compatible); missing required fields fail loudly.
 */
import { readFile } from "node:fs/promises";
import { z } from "zod";
import type {
  ConfigRevision,
  GitOpsController,
  LogLine,
  MetricSeries,
  ObservationSet,
  RequestObservation,
  ServiceInfo,
  TraceSpan,
} from "../../core/index.js";

const isoWithOffset = z.string().refine((s) => !Number.isNaN(Date.parse(s)), "must be an ISO-8601 timestamp");
const toUtc = (s: string) => new Date(Date.parse(s)).toISOString();

const REQUIRED_COLUMNS = [
  "timestamp",
  "route",
  "service",
  "outcome",
  "attempt_number",
  "is_canary",
  "mesh_rejected",
  "latency_ms",
] as const;

const FixtureSchema = z.object({
  scenario: z.object({ id: z.string(), title: z.string() }).loose(),
  window: z
    .object({
      start: isoWithOffset,
      end: isoWithOffset,
      request_rate_per_second: z.number().positive().optional(),
    })
    .loose(),
  services: z
    .array(z.object({ id: z.string(), name: z.string(), owning_team: z.string(), on_edge_path: z.boolean() }))
    .default([]),
  controllers: z
    .array(
      z.object({
        name: z.string(),
        style: z.enum(["argo", "flux"]),
        self_heal: z.boolean(),
        watches: z.array(z.string()),
      }),
    )
    .default([]),
  request_observations: z.object({
    columns: z.array(z.string()),
    rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))),
  }),
  metric_series: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        labels: z.record(z.string(), z.string()),
        window_start: isoWithOffset,
        window_end: isoWithOffset,
        value: z.number(),
      }),
    )
    .default([]),
  log_lines: z
    .array(
      z.object({
        id: z.string(),
        timestamp: isoWithOffset,
        service: z.string(),
        level: z.enum(["debug", "info", "warn", "error"]),
        message: z.string(),
        trace_id: z.string().nullable().default(null),
      }),
    )
    .default([]),
  trace_spans: z
    .array(
      z.object({
        id: z.string(),
        trace_id: z.string(),
        span_id: z.string(),
        parent_span_id: z.string().nullable().default(null),
        service: z.string(),
        span_kind: z.enum(["SERVER", "CLIENT", "INTERNAL", "PRODUCER", "CONSUMER"]),
        status_code: z.number().nullable().default(null),
        attributes: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}),
      }),
    )
    .default([]),
  config_revisions: z
    .array(
      z.object({
        id: z.string(),
        source: z.enum(["git", "gitops", "k8s-audit", "feature-flag"]).default("git"),
        repository: z.string(),
        path: z.string(),
        object_kind: z.string(),
        object_name: z.string(),
        field: z.string(),
        previous_value: z.string(),
        current_value: z.string(),
        commit_sha: z.string().nullable().default(null),
        author: z.string(),
        committed_at: isoWithOffset,
        merged_at: isoWithOffset.nullable().default(null),
        synced_at: isoWithOffset.nullable().default(null),
        merger: z.string().nullable().default(null),
        message: z.string(),
        is_emergency: z.boolean(),
      }),
    )
    .default([]),
});

export type RawFixture = z.infer<typeof FixtureSchema>;

export class FixtureFormatError extends Error {
  constructor(
    readonly source: string,
    message: string,
  ) {
    super(`${source}: ${message}`);
    this.name = "FixtureFormatError";
  }
}

/** Translate the columnar request rows into named, derived-id domain records. */
function toRequests(raw: RawFixture, source: string): RequestObservation[] {
  const { columns, rows } = raw.request_observations;
  const index = new Map(columns.map((c, i) => [c, i]));
  const missing = REQUIRED_COLUMNS.filter((c) => !index.has(c));
  if (missing.length > 0)
    throw new FixtureFormatError(source, `request_observations missing columns: ${missing.join(", ")}`);
  const col = (row: unknown[], name: (typeof REQUIRED_COLUMNS)[number]) => row[index.get(name)!];
  const startMs = Date.parse(raw.window.start);

  return rows.map((row, i) => {
    const n = i + 1;
    const offset = Number(col(row, "timestamp"));
    const outcome = col(row, "outcome");
    if (!Number.isFinite(offset))
      throw new FixtureFormatError(source, `row ${n}: timestamp offset is not a number`);
    if (outcome !== "success" && outcome !== "error")
      throw new FixtureFormatError(source, `row ${n}: outcome must be "success" or "error"`);
    return {
      id: `REQ-${String(n).padStart(5, "0")}`,
      timestamp: new Date(startMs + offset * 1000).toISOString(),
      route: String(col(row, "route")),
      service: String(col(row, "service")),
      outcome,
      attemptNumber: Number(col(row, "attempt_number")),
      isCanary: col(row, "is_canary") === true,
      meshRejected: col(row, "mesh_rejected") === true,
      latencyMs: Number(col(row, "latency_ms")),
    };
  });
}

export function parseCompactFixture(json: unknown, source = "fixture"): ObservationSet {
  const parsed = FixtureSchema.safeParse(json);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new FixtureFormatError(
      source,
      `${first?.path.join(".") || "(root)"}: ${first?.message ?? "invalid"}`,
    );
  }
  const raw = parsed.data;

  const services: ServiceInfo[] = raw.services.map((s) => ({
    id: s.id,
    name: s.name,
    owningTeam: s.owning_team,
    onEdgePath: s.on_edge_path,
  }));
  const controllers: GitOpsController[] = raw.controllers.map((c) => ({
    name: c.name,
    style: c.style,
    selfHeal: c.self_heal,
    watches: c.watches,
  }));
  const metrics: MetricSeries[] = raw.metric_series.map((m) => ({
    id: m.id,
    name: m.name,
    labels: m.labels,
    windowStart: toUtc(m.window_start),
    windowEnd: toUtc(m.window_end),
    value: m.value,
  }));
  const logs: LogLine[] = raw.log_lines.map((l) => ({
    id: l.id,
    timestamp: toUtc(l.timestamp),
    service: l.service,
    level: l.level,
    message: l.message,
    traceId: l.trace_id,
  }));
  const spans: TraceSpan[] = raw.trace_spans.map((s) => ({
    id: s.id,
    traceId: s.trace_id,
    spanId: s.span_id,
    parentSpanId: s.parent_span_id,
    service: s.service,
    spanKind: s.span_kind,
    statusCode: s.status_code,
    attributes: s.attributes,
  }));
  const revisions: ConfigRevision[] = raw.config_revisions.map((r) => ({
    id: r.id,
    source: r.source,
    repository: r.repository,
    path: r.path,
    objectKind: r.object_kind,
    objectName: r.object_name,
    field: r.field,
    previousValue: r.previous_value,
    currentValue: r.current_value,
    commitSha: r.commit_sha,
    author: r.author,
    committedAt: toUtc(r.committed_at),
    mergedAt: r.merged_at ? toUtc(r.merged_at) : null,
    syncedAt: r.synced_at ? toUtc(r.synced_at) : null,
    merger: r.merger,
    message: r.message,
    isEmergency: r.is_emergency,
  }));

  return {
    scenarioId: raw.scenario.id,
    title: raw.scenario.title,
    window: {
      start: toUtc(raw.window.start),
      end: toUtc(raw.window.end),
      requestRatePerSecond: raw.window.request_rate_per_second ?? 0,
    },
    services,
    controllers,
    requests: toRequests(raw, source),
    metrics,
    logs,
    spans,
    revisions,
  };
}

export async function loadCompactFixture(path: string): Promise<ObservationSet> {
  let json: unknown;
  try {
    json = JSON.parse(await readFile(path, "utf8"));
  } catch (err) {
    throw new FixtureFormatError(path, `cannot read JSON (${(err as Error).message})`);
  }
  return parseCompactFixture(json, path);
}
