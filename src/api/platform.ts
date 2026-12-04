/**
 * Platform routes and hooks (R7, R13, R17, §14B):
 * - a server span and request metrics for every API call (continuing an incoming `traceparent`);
 * - `/metrics` for the Collector's prometheus receiver;
 * - `/platform/status` (dependencies, mode, labels), `/platform/alerts` (the three 14B alerts and the
 *   dead-man's switch, with firing/clearing history from Prometheus), `/platform/dashboard` (14B),
 *   `/platform/pipeline` (Collector fault checks) and `/telemetry/query` (live → backup failover);
 * - fail-closed gate: state-changing requests are refused while the platform is read-only.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { PlatformConfig } from "../core/index.js";
import type { ObservationRepository, IncidentRepository } from "../app/repositories.js";
import type { PlatformStatusService } from "../app/platform-status.js";
import type { Tracer } from "../adapters/otel/tracer.js";
import type { PlatformMetrics } from "../adapters/otel/platform-metrics.js";
import type { TelemetryRouter } from "../adapters/live/router.js";
import { TelemetryUnavailableError } from "../adapters/live/router.js";
import { inspectPipeline } from "../adapters/live/pipeline.js";
import type { TelemetrySettings } from "../adapters/live/settings.js";
import type { PgPlatformState } from "../adapters/postgres/platform.js";

export interface PlatformDeps {
  readonly status: PlatformStatusService;
  readonly metrics: PlatformMetrics;
  readonly tracer: Tracer;
  readonly router: TelemetryRouter;
  readonly telemetry: () => TelemetrySettings;
  readonly state: PgPlatformState;
  readonly reasoningStatus: () => Promise<{ adapter: string; available: boolean; reason?: string }>;
}

interface Ctx {
  readonly platform: PlatformDeps;
  readonly config: () => PlatformConfig;
  readonly incidents: IncidentRepository;
  readonly observations: ObservationRepository;
}

const span = Symbol("span");
type Traced = FastifyRequest & {
  [span]?: { end: (a?: Record<string, string | number>, e?: string | null) => void; start: number };
};

/** Hooks first, so every route registered afterwards is traced, measured and gated. */
export function registerPlatformHooks(app: FastifyInstance, ctx: Ctx) {
  const { tracer, metrics, status } = ctx.platform;
  app.addHook("onRequest", async (req: Traced) => {
    const header = req.headers["traceparent"];
    const s = tracer.begin(
      `${req.method} ${req.routeOptions.url ?? req.url}`,
      { "http.request.method": req.method, "url.path": req.url.split("?")[0] ?? req.url },
      { kind: "server", traceparent: typeof header === "string" ? header : null },
    );
    req[span] = { end: s.end, start: performance.now() };
  });
  app.addHook("onResponse", async (req: Traced, reply) => {
    const s = req[span];
    if (!s) return;
    const route = req.routeOptions.url ?? "unmatched";
    const code = String(reply.statusCode);
    s.end(
      { "http.route": route, "http.response.status_code": reply.statusCode },
      reply.statusCode >= 500 ? `HTTP ${code}` : null,
    );
    // Scrapes and balancer probes would dominate the platform's own SLO; they are traced, not counted.
    if (route === "/metrics" || route === "/ready" || route === "/health") return;
    metrics.httpRequests.inc({ route, method: req.method, code });
    metrics.httpDuration.observe((performance.now() - s.start) / 1000, { route });
  });
  // Fail-closed: no state change while the store / audit trail is unreachable.
  app.addHook("preHandler", async (req, reply) => {
    if (req.method === "GET" || req.method === "HEAD" || req.url.startsWith("/platform")) return;
    const st = await status.status();
    if (st.mode === "read-only")
      return reply.status(503).send({
        error: "read_only_mode",
        message:
          "platform is read-only: the state store or audit trail is unreachable, so remediation is refused",
        detail: { labels: st.labels, instance: st.instance },
      });
  });
}

const PipelineQuery = z.object({
  minutes: z.coerce.number().positive().max(180).default(5),
  run: z
    .string()
    .regex(/^[0-9a-f]{1,32}$/)
    .optional(),
});
const TelemetryQuery = z.object({
  signal: z.enum(["metrics", "logs", "traces"]),
  name: z.string().min(1).optional(),
  service: z.string().min(1).optional(),
  traceId: z
    .string()
    .regex(/^[0-9a-f]{1,32}$/)
    .optional(),
  contains: z.string().max(200).optional(),
  minutes: z.coerce
    .number()
    .positive()
    .max(72 * 60)
    .default(15),
  scenario: z.string().min(1).optional(),
  reading: z.enum(["part1", "corrected"]).default("corrected"),
});

const AlertRules = z.object({
  data: z.object({
    groups: z.array(
      z.object({
        rules: z.array(
          z.object({
            type: z.string(),
            name: z.string(),
            state: z.string().optional(),
            query: z.string(),
            labels: z.record(z.string(), z.string()).optional(),
            annotations: z.record(z.string(), z.string()).optional(),
            alerts: z
              .array(z.object({ activeAt: z.string().optional(), labels: z.record(z.string(), z.string()) }))
              .optional(),
          }),
        ),
      }),
    ),
  }),
});

/** Firing intervals of each alert from Prometheus' ALERTS series (evidence of firing and clearing). */
function intervals(values: readonly [number, string][], step: number) {
  const out: { from: string; to: string | null }[] = [];
  let start: number | null = null;
  let last = 0;
  for (const [ts] of values) {
    if (start === null) start = ts;
    else if (ts - last > step * 1.5) {
      out.push({ from: new Date(start * 1000).toISOString(), to: new Date(last * 1000).toISOString() });
      start = ts;
    }
    last = ts;
  }
  if (start !== null) {
    const stillFiring = Date.now() / 1000 - last < step * 2;
    out.push({
      from: new Date(start * 1000).toISOString(),
      to: stillFiring ? null : new Date(last * 1000).toISOString(),
    });
  }
  return out;
}

/** Query-string validation at the boundary: a bad query is a 400, never a 500. */
function query<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  throw Object.assign(new Error(`${issue?.path.join(".") || "query"}: ${issue?.message ?? "invalid"}`), {
    statusCode: 400,
  });
}

export function registerPlatformRoutes(app: FastifyInstance, ctx: Ctx) {
  const { platform } = ctx;

  app.get("/metrics", async (_req, reply) => {
    const exp = platform.tracer.exportState();
    platform.metrics.exportBuffered.set(exp.buffered);
    platform.metrics.exportDropped.set(exp.dropped);
    platform.metrics.collectorReachable.set(exp.reachable ? 1 : 0);
    return reply.type("text/plain; version=0.0.4").send(await platform.metrics.registry.render());
  });

  app.get("/platform/status", async () => {
    const st = await platform.status.status(true);
    return {
      ...st,
      telemetry: {
        adapter: platform.telemetry().adapter,
        failovers: platform.router.recentFailovers(),
        queriesLastMinute: platform.router.budget.used(),
      },
      selfTelemetry: platform.tracer.exportState(),
      reasoning: await platform.reasoningStatus(),
    };
  });

  app.get("/platform/alerts", async () => {
    const prom = platform.router.live().prometheus;
    const s = platform.telemetry();
    try {
      const res = await fetch(`${s.prometheusUrl}/api/v1/rules?type=alert`, {
        signal: AbortSignal.timeout(s.timeoutMs),
      });
      const rules = AlertRules.parse(await res.json()).data.groups.flatMap((g) => g.rules);
      const to = new Date().toISOString();
      const from = new Date(Date.now() - 30 * 60_000).toISOString();
      const step = 5;
      const history = await prom.rangeQuery(`ALERTS{alertstate="firing"}`, { from, to }, step);
      return {
        available: true,
        source: `${s.prometheusUrl}/alerts`,
        deadMansSwitch:
          rules.find((r) => r.name === "Watchdog")?.state === "firing"
            ? "firing (alerting pipeline healthy)"
            : "SILENT (alerting pipeline broken)",
        alerts: rules.map((r) => ({
          name: r.name,
          id: r.labels?.["alert_id"] ?? null,
          state: r.state ?? "unknown",
          severity: r.labels?.["severity"] ?? null,
          condition: r.annotations?.["condition"] ?? r.annotations?.["summary"] ?? "",
          window: r.annotations?.["window"] ?? null,
          recovery: r.annotations?.["recovery"] ?? null,
          query: r.query,
          active: (r.alerts ?? []).map((a) => ({ since: a.activeAt ?? null, labels: a.labels })),
          history: history
            .filter((h) => h.metric["alertname"] === r.name)
            .flatMap((h) => intervals(h.values ?? [], step).map((i) => ({ ...i, labels: h.metric }))),
        })),
      };
    } catch (err) {
      return {
        available: false,
        source: `${s.prometheusUrl}/alerts`,
        reason: (err as Error).message,
        deadMansSwitch: "UNKNOWN (Prometheus unreachable)",
        alerts: [],
      };
    }
  });

  app.get("/platform/pipeline", async (req) => {
    const { minutes, run } = query(PipelineQuery, req.query);
    const to = new Date().toISOString();
    const from = new Date(Date.now() - minutes * 60_000).toISOString();
    return inspectPipeline(platform.router, platform.telemetry(), { from, to }, run ? { run } : {});
  });

  app.get("/platform/dashboard", async () => {
    const prom = platform.router.live().prometheus;
    const c = ctx.config();
    const q = async (query: string) => {
      try {
        return { query, result: await prom.instant(query) };
      } catch (err) {
        return { query, error: (err as Error).message, result: [] };
      }
    };
    const [rate, errRate, apiRate, apiP95, apiAvail] = await Promise.all([
      q(`sum by (service_name) (rate(mesh_requests_total[1m]))`),
      q(
        `sum by (service_name) (rate(mesh_requests_total{http_response_status_code=~"5.."}[1m])) / sum by (service_name) (rate(mesh_requests_total[1m]))`,
      ),
      q(`sum by (instance) (rate(chabagan_http_requests_total[1m]))`),
      q(`chabagan:api_latency_p95_seconds:5m`),
      q(`chabagan:api_availability:ratio_rate5m`),
    ]);
    const open = (await ctx.incidents.list()).filter((i) => i.status !== "RESOLVED");
    const hb = await platform.state.latestHeartbeat().catch(() => null);
    const queue = await platform.state.outboxStats().catch(() => null);
    return {
      measuredAt: new Date().toISOString(),
      label: "measured (live Prometheus) · mesh traffic simulated",
      services: rate.result.map((r) => {
        const service = r.labels["service_name"] ?? "unknown";
        return {
          service,
          requestRate: r.value,
          errorRate: errRate.result.find((e) => e.labels["service_name"] === service)?.value ?? 0,
        };
      }),
      incidents: open.map((i) => ({
        id: i.id,
        scenario: i.scenarioId,
        status: i.status,
        objective: i.assessment.ladder.objective,
        burn: i.assessment.ladder.tiers.map((t) => ({
          tier: t.tier,
          long: t.long.burnRate,
          short: t.short.burnRate,
          fires: t.fires,
        })),
        errorBudgetRemaining:
          1 -
          i.assessment.ladder.singleWindow.burnRate *
            (i.assessment.window.observedSeconds / (c.slo.defaults.windowDays * 86400)),
        excludedByRule: i.assessment.sli.requests.rules,
      })),
      worker: hb
        ? { ...hb, healthy: hb.ageSeconds < 30 }
        : { healthy: false, detail: "no worker heartbeat recorded" },
      queue,
      platformApi: {
        requestRatePerInstance: apiRate.result.map((r) => ({ instance: r.labels["instance"], rps: r.value })),
        latencyP95Seconds: apiP95.result[0]?.value ?? null,
        availability5m: apiAvail.result[0]?.value ?? null,
        method:
          "p95 of chabagan_http_request_duration_seconds over 5m, all routes except /metrics, measured server-side per instance; concurrency = live UI + drills",
      },
      queries: [rate, errRate, apiRate, apiP95, apiAvail].map((x) => x.query),
    };
  });

  app.get("/telemetry/query", async (req, reply) => {
    const q = query(TelemetryQuery, req.query);
    const to = new Date().toISOString();
    const from = new Date(Date.now() - q.minutes * 60_000).toISOString();
    const backup = q.scenario ? await ctx.observations.get(q.scenario, q.reading) : null;
    const ports = platform.router.ports(backup);
    try {
      const range = { from, to };
      const result =
        q.signal === "metrics"
          ? await ports.series(
              q.name ?? "mesh_requests_total",
              q.service ? { service_name: q.service } : {},
              range,
            )
          : q.signal === "logs"
            ? await ports.lines(q.service ?? c0(ctx), range, q.contains)
            : await ports.spans(range, {
                ...(q.service ? { service: q.service } : {}),
                ...(q.traceId ? { traceId: q.traceId } : {}),
              });
      return {
        adapter: platform.telemetry().adapter,
        range,
        count: result.items.length,
        provenance: result.provenance,
        items: result.items.slice(0, 200),
      };
    } catch (err) {
      if (err instanceof TelemetryUnavailableError)
        return reply.status(503).send({
          error: "telemetry_unavailable",
          message: `${err.message} — analysis is read-only until a path returns`,
          detail: { reasons: err.reasons },
        });
      throw err;
    }
  });
}

const c0 = (ctx: Ctx) => ctx.config().edge.measuredAt;
