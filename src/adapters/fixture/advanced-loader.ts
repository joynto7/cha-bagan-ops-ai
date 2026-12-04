/**
 * Anti-Corruption Layer for the advanced fixture package (`fixtures/advanced/`): validates the snake_case
 * file format with zod and translates it into the domain's AdvancedCase / CounterSeries. Nothing outside
 * this file knows the file layout. Every text field stays untrusted data.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { AdvancedCase, CounterSeries } from "../../core/index.js";
import type { AdvancedCaseSource } from "../../ports/telemetry.js";
import { FixtureFormatError } from "./compact-loader.js";

const iso = z.string().refine((s) => !Number.isNaN(Date.parse(s)), { message: "expected an ISO timestamp" });
const labels = z.record(z.string(), z.string());

const CounterSet = z.object({
  start: iso,
  step_seconds: z.number().int().positive(),
  series: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      labels,
      values: z.array(z.number().nonnegative().nullable()),
    }),
  ),
});

const CaseFile = z.object({
  id: z.string().min(1),
  title: z.string(),
  variant_of: z.string().nullable(),
  window: z.object({ start: iso, end: iso }),
  services: z.array(z.string()),
  calls: z.array(z.object({ from: z.string(), to: z.string() })),
  responses: z.array(
    z.object({
      id: z.string(),
      first_seen: iso,
      last_seen: iso,
      reporter: z.enum(["source", "destination", "waypoint"]),
      source: z.string(),
      destination: z.string(),
      route: z.string(),
      status: z.number().int(),
      response_flags: z.string().nullable(),
      grpc_status: z.number().int().nullable(),
      protocol: z.enum(["http1", "http2", "grpc"]),
      count: z.number().int().nonnegative(),
      trace_ids: z.array(z.string()),
      request_ids: z.array(z.string()),
    }),
  ),
  changes: z.array(
    z.object({
      id: z.string(),
      source: z.enum(["git", "gitops", "k8s-audit", "feature-flag"]),
      effective_at: iso,
      recorded_at: iso,
      object_kind: z.string(),
      object_name: z.string(),
      service: z.string(),
      field: z.string().nullable(),
      from: z.string().nullable(),
      to: z.string().nullable(),
      sha: z.string().nullable(),
      author: z.string().nullable(),
      committer: z.string().nullable(),
      co_authors: z.array(z.string()),
      merger: z.string().nullable(),
      applied_by: z.string().nullable(),
      change_record: z.string().nullable(),
      message: z.string(),
    }),
  ),
  signals: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      labels,
      start: iso,
      step_seconds: z.number().int().positive(),
      values: z.array(z.number().nullable()),
      exemplars: z.record(z.string(), z.string()).default({}),
    }),
  ),
  spans: z.array(
    z.object({
      id: z.string(),
      trace_id: z.string(),
      span_id: z.string(),
      parent_span_id: z.string().nullable(),
      service: z.string(),
      span_kind: z.enum(["SERVER", "CLIENT", "INTERNAL", "PRODUCER", "CONSUMER"]),
      started_at: iso,
      status_code: z.number().int().nullable(),
      attributes: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
    }),
  ),
  logs: z.array(
    z.object({
      id: z.string(),
      at: iso,
      service: z.string(),
      level: z.enum(["debug", "info", "warn", "error"]),
      message: z.string(),
      trace_id: z.string().nullable(),
      request_id: z.string().nullable(),
      labels,
    }),
  ),
  alerts: z.array(z.object({ id: z.string(), service: z.string(), sli: z.string(), fired_at: iso })),
  counters: CounterSet.nullable(),
});

const IndexFile = z.object({
  seed: z.number(),
  counters: z.string(),
  cases: z.array(
    z
      .object({ id: z.string(), title: z.string(), file: z.string(), variant_of: z.string().nullable() })
      .loose(),
  ),
});

export interface AdvancedEntry {
  readonly id: string;
  readonly title: string;
  readonly variantOf: string | null;
}

const at = (start: string, step: number, i: number) =>
  new Date(Date.parse(start) + i * step * 1000).toISOString();

function counters(c: z.infer<typeof CounterSet>): CounterSeries[] {
  return c.series.map((s) => ({
    id: s.id,
    name: s.name,
    labels: s.labels,
    start: c.start,
    stepSeconds: c.step_seconds,
    values: s.values,
  }));
}

function toCase(f: z.infer<typeof CaseFile>): AdvancedCase {
  return {
    id: f.id,
    title: f.title,
    variantOf: f.variant_of,
    window: f.window,
    services: f.services,
    calls: f.calls,
    responses: f.responses.map((r) => ({
      id: r.id,
      firstSeen: r.first_seen,
      lastSeen: r.last_seen,
      reporter: r.reporter,
      source: r.source,
      destination: r.destination,
      route: r.route,
      status: r.status,
      flags: r.response_flags,
      grpcStatus: r.grpc_status,
      protocol: r.protocol,
      count: r.count,
      traceIds: r.trace_ids,
      requestIds: r.request_ids,
    })),
    changes: f.changes.map((c) => ({
      id: c.id,
      source: c.source,
      effectiveAt: c.effective_at,
      recordedAt: c.recorded_at,
      objectKind: c.object_kind,
      objectName: c.object_name,
      service: c.service,
      field: c.field,
      from: c.from,
      to: c.to,
      sha: c.sha,
      author: c.author,
      committer: c.committer,
      coAuthors: c.co_authors,
      merger: c.merger,
      appliedBy: c.applied_by,
      changeRecord: c.change_record,
      message: c.message,
    })),
    signals: f.signals.map((s) => ({
      id: s.id,
      name: s.name,
      labels: s.labels,
      points: s.values.map((value, i) => ({
        at: at(s.start, s.step_seconds, i),
        value,
        exemplarTraceId: s.exemplars[String(i)] ?? null,
      })),
    })),
    spans: f.spans.map((s) => ({
      id: s.id,
      traceId: s.trace_id,
      spanId: s.span_id,
      parentSpanId: s.parent_span_id,
      service: s.service,
      spanKind: s.span_kind,
      startedAt: s.started_at,
      statusCode: s.status_code,
      attributes: s.attributes,
    })),
    logs: f.logs.map((l) => ({
      id: l.id,
      at: l.at,
      service: l.service,
      level: l.level,
      message: l.message,
      traceId: l.trace_id,
      requestId: l.request_id,
      labels: l.labels,
    })),
    alerts: f.alerts.map((a) => ({ id: a.id, service: a.service, sli: a.sli, firedAt: a.fired_at })),
    counters: f.counters ? counters(f.counters) : [],
  };
}

async function readJson<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(JSON.parse(await readFile(path, "utf8")));
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new FixtureFormatError(path, `${issue.path.join(".")}: ${issue.message}`);
  }
  return parsed.data;
}

export class AdvancedCatalog implements AdvancedCaseSource {
  private readonly dir: string;
  private cache = new Map<string, AdvancedCase>();
  private countersCache: CounterSeries[] | null = null;

  constructor(fixturesRoot: string) {
    this.dir = join(fixturesRoot, "advanced");
  }

  private index() {
    return readJson(join(this.dir, "index.json"), IndexFile);
  }

  async list(): Promise<AdvancedEntry[]> {
    return (await this.index()).cases.map((c) => ({ id: c.id, title: c.title, variantOf: c.variant_of }));
  }

  /** null for an unknown case id (the API answers 404). */
  async load(id: string): Promise<AdvancedCase | null> {
    const hit = this.cache.get(id);
    if (hit) return hit;
    const entry = (await this.index()).cases.find((c) => c.id === id);
    if (!entry) return null;
    const kase = toCase(await readJson(join(this.dir, entry.file), CaseFile));
    this.cache.set(id, kase);
    return kase;
  }

  async counters72h(): Promise<CounterSeries[]> {
    if (this.countersCache) return this.countersCache;
    const idx = await this.index();
    this.countersCache = counters(await readJson(join(this.dir, idx.counters), CounterSet));
    return this.countersCache;
  }
}
