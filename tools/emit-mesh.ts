/**
 * Simulated service mesh → OTel Collector (R7 drills). Labelled **simulated** (§14D).
 *
 * Emits all three signals over OTLP/HTTP for the edge path in config/platform.yaml:
 * traces (SERVER/CLIENT spans per hop), logs (with trace ids) and metrics (cumulative request
 * counters and a latency histogram with trace exemplars). It deliberately uses the legacy
 * `http.status_code` attribute so the Collector's transform processor has something to normalise.
 *
 *   npx tsx tools/emit-mesh.ts [--seconds 60] [--rps 20] [--error-rate 0.05] [--fault <kind>]
 *
 * Faults (one at a time):
 *   broken-traceparent  the second hop drops the traceparent header → its spans start new traces
 *   split-sampler       spans of one trace are sent to two Collectors with independent tail samplers
 *   drop-exemplars      metrics are sent without exemplars
 *
 * Metrics are cumulative and retried with the same values while the Collector is down, so a
 * Collector outage leaves a gap but never double-counts once collection resumes.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

type Fault = "broken-traceparent" | "split-sampler" | "drop-exemplars" | null;

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
};
const seconds = Number(arg("seconds", "60"));
const rps = Number(arg("rps", "20"));
const errorRate = Number(arg("error-rate", "0.05"));
const fault = (arg("fault", "") || null) as Fault;
const collectorA = arg("collector", process.env["OTLP_ENDPOINT"] ?? "http://127.0.0.1:4318");
const collectorB = arg("collector-b", "http://127.0.0.1:4328");
const config = parse(readFileSync(process.env["PLATFORM_CONFIG"] ?? "config/platform.yaml", "utf8")) as {
  edge: { path: string[] };
};
const path = config.edge.path.slice(0, 3); // entry → two downstream hops
const runId = randomBytes(4).toString("hex");

const hex = (n: number) => randomBytes(n).toString("hex");
const nowNs = () => BigInt(Date.now()) * 1_000_000n;
type Attr = { key: string; value: Record<string, unknown> };
const attrs = (o: Record<string, string | number | boolean>): Attr[] =>
  Object.entries(o).map(([key, v]) => ({
    key,
    value:
      typeof v === "string"
        ? { stringValue: v }
        : typeof v === "boolean"
          ? { boolValue: v }
          : Number.isInteger(v)
            ? { intValue: String(v) }
            : { doubleValue: v },
  }));
const resource = (service: string) => ({
  attributes: attrs({ "service.name": service, "mesh.simulated": true, "mesh.run": runId }),
});

interface Span {
  service: string;
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: 2 | 3;
  start: bigint;
  end: bigint;
  status: number;
}
interface Log {
  service: string;
  time: bigint;
  level: "INFO" | "ERROR";
  body: string;
  traceId: string;
  spanId: string;
  status: number;
}

// Cumulative metric state per (service, status): never reset while the process runs.
const BOUNDS = [0.025, 0.05, 0.1, 0.25, 0.5, 1];
interface Hist {
  count: number;
  sum: number;
  buckets: number[];
  exemplars: { traceId: string; spanId: string; value: number; time: bigint }[];
}
const hists = new Map<string, Hist>();
const startNs = nowNs();

let spans: Span[] = [];
let logs: Log[] = [];
const sent = { requests: 0, entryRequests: 0, spans: 0, logs: 0, metricBatches: 0, failures: 0 };

function request() {
  sent.requests += 1;
  sent.entryRequests += 1;
  const failing = Math.random() < errorRate;
  const status = failing ? 503 : 200;
  const t0 = nowNs();
  let traceId = hex(16);
  let parent: string | null = null;
  path.forEach((service, hop) => {
    if (hop === 1 && fault === "broken-traceparent") {
      // The header was lost: this hop starts a brand-new trace with no parent.
      traceId = hex(16);
      parent = null;
    }
    const server: Span = {
      service,
      traceId,
      spanId: hex(8),
      parentSpanId: parent,
      name: `${service} /pay`,
      kind: 2,
      start: t0 + BigInt(hop) * 2_000_000n,
      end: t0 + BigInt(40 - hop * 5) * 1_000_000n,
      status: failing ? status : 200,
    };
    spans.push(server);
    const latency = Number(server.end - server.start) / 1e9 + (failing ? 0.3 : Math.random() * 0.05);
    observe(service, server.status, latency, traceId, server.spanId);
    if (failing && hop === path.length - 1)
      logs.push({
        service,
        time: server.end,
        level: "ERROR",
        body: `upstream overflow: returned ${status} (simulated)`,
        traceId,
        spanId: server.spanId,
        status,
      });
    else if (Math.random() < 0.1)
      logs.push({
        service,
        time: server.end,
        level: "INFO",
        body: "request served (simulated)",
        traceId,
        spanId: server.spanId,
        status: 200,
      });
    if (hop < path.length - 1) {
      const client: Span = {
        service,
        traceId,
        spanId: hex(8),
        parentSpanId: server.spanId,
        name: `call ${path[hop + 1]}`,
        kind: 3,
        start: server.start + 1_000_000n,
        end: server.end - 1_000_000n,
        status: server.status,
      };
      spans.push(client);
      parent = client.spanId;
    }
  });
}

function observe(service: string, status: number, latency: number, traceId: string, spanId: string) {
  const key = `${service}|${status}`;
  const h = hists.get(key) ?? { count: 0, sum: 0, buckets: BOUNDS.map(() => 0).concat(0), exemplars: [] };
  h.count += 1;
  h.sum += latency;
  const i = BOUNDS.findIndex((b) => latency <= b);
  h.buckets[i === -1 ? BOUNDS.length : i]! += 1;
  if (status >= 500 && fault !== "drop-exemplars")
    h.exemplars.push({ traceId, spanId, value: latency, time: nowNs() });
  hists.set(key, h);
}

async function post(endpoint: string, path: string, body: unknown) {
  const res = await fetch(`${endpoint}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(2000),
  });
  if (!res.ok) throw new Error(`${path} → ${res.status} ${await res.text()}`);
}

const byService = <T extends { service: string }>(items: T[]) => {
  const m = new Map<string, T[]>();
  for (const x of items) m.set(x.service, [...(m.get(x.service) ?? []), x]);
  return m;
};

async function flushTraces() {
  const batch = spans;
  spans = [];
  if (batch.length === 0) return;
  // split-sampler: the entry service's spans go to Collector A, downstream spans to Collector B.
  const routes = new Map<string, Span[]>();
  for (const s of batch) {
    const target = fault === "split-sampler" && s.service !== path[0] ? collectorB : collectorA;
    routes.set(target, [...(routes.get(target) ?? []), s]);
  }
  try {
    for (const [endpoint, items] of routes)
      await post(endpoint, "/v1/traces", {
        resourceSpans: [...byService(items)].map(([service, list]) => ({
          resource: resource(service),
          scopeSpans: [
            {
              scope: { name: "emit-mesh" },
              spans: list.map((s) => ({
                traceId: s.traceId,
                spanId: s.spanId,
                ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
                name: s.name,
                kind: s.kind,
                startTimeUnixNano: s.start.toString(),
                endTimeUnixNano: s.end.toString(),
                attributes: attrs({ "http.status_code": s.status, "http.method": "POST" }),
                status: { code: s.status >= 500 ? 2 : 1 },
              })),
            },
          ],
        })),
      });
    sent.spans += batch.length;
  } catch {
    sent.failures += 1;
    spans = batch.concat(spans).slice(-20_000); // same span ids on retry
  }
}

async function flushLogs() {
  const batch = logs;
  logs = [];
  if (batch.length === 0) return;
  try {
    await post(collectorA, "/v1/logs", {
      resourceLogs: [...byService(batch)].map(([service, list]) => ({
        resource: resource(service),
        scopeLogs: [
          {
            scope: { name: "emit-mesh" },
            logRecords: list.map((l) => ({
              timeUnixNano: l.time.toString(),
              severityText: l.level,
              severityNumber: l.level === "ERROR" ? 17 : 9,
              body: { stringValue: l.body },
              traceId: l.traceId,
              spanId: l.spanId,
              attributes: attrs({ "http.status_code": l.status }),
            })),
          },
        ],
      })),
    });
    sent.logs += batch.length;
  } catch {
    sent.failures += 1;
    logs = batch.concat(logs).slice(-20_000);
  }
}

async function flushMetrics() {
  const now = nowNs();
  const perService = new Map<string, { status: number; h: Hist }[]>();
  for (const [key, h] of hists) {
    const [service, status] = key.split("|") as [string, string];
    perService.set(service, [...(perService.get(service) ?? []), { status: Number(status), h }]);
  }
  try {
    await post(collectorA, "/v1/metrics", {
      resourceMetrics: [...perService].map(([service, list]) => ({
        resource: resource(service),
        scopeMetrics: [
          {
            scope: { name: "emit-mesh" },
            metrics: [
              {
                name: "mesh_requests",
                description: "Requests served (simulated mesh)",
                sum: {
                  aggregationTemporality: 2,
                  isMonotonic: true,
                  dataPoints: list.map(({ status, h }) => ({
                    attributes: attrs({ "http.status_code": status }),
                    startTimeUnixNano: startNs.toString(),
                    timeUnixNano: now.toString(),
                    asInt: String(h.count),
                  })),
                },
              },
              {
                name: "mesh_request_duration",
                unit: "s",
                description: "Request latency (simulated mesh)",
                histogram: {
                  aggregationTemporality: 2,
                  dataPoints: list.map(({ status, h }) => ({
                    attributes: attrs({ "http.status_code": status }),
                    startTimeUnixNano: startNs.toString(),
                    timeUnixNano: now.toString(),
                    count: String(h.count),
                    sum: h.sum,
                    bucketCounts: h.buckets.map(String),
                    explicitBounds: BOUNDS,
                    exemplars: h.exemplars.map((e) => ({
                      timeUnixNano: e.time.toString(),
                      asDouble: e.value,
                      traceId: e.traceId,
                      spanId: e.spanId,
                    })),
                  })),
                },
              },
            ],
          },
        ],
      })),
    });
    for (const { h } of [...perService.values()].flat()) h.exemplars = [];
    sent.metricBatches += 1;
  } catch {
    sent.failures += 1; // cumulative: the next flush carries the same totals plus new requests
  }
}

console.log(
  `emit-mesh run ${runId}: ${path.join(" → ")} · ${rps} rps · error rate ${errorRate} · fault ${fault ?? "none"} · ${seconds}s (simulated)`,
);
const until = Date.now() + seconds * 1000;
let tick = 0;
while (Date.now() < until) {
  for (let i = 0; i < rps; i++) request();
  await flushTraces();
  await flushLogs();
  if (tick % 5 === 0) await flushMetrics();
  tick += 1;
  await new Promise((r) => setTimeout(r, 1000));
}
await flushTraces();
await flushLogs();
await flushMetrics();
console.log(`emit-mesh run ${runId} done: ${JSON.stringify(sent)}`);
console.log(JSON.stringify({ runId, ...sent }));
