/**
 * Live TraceQuery over Tempo (TraceQL search + trace by id). Translates OTLP JSON spans into domain
 * TraceSpans. Search results are bounded (limit) so a broad query cannot fan out unboundedly.
 */
import { z } from "zod";
import type { SpanKind, TraceSpan } from "../../core/index.js";
import type { QueryResult, TimeRange, TraceQuery } from "../../ports/telemetry.js";
import { getJson, seconds, type QueryBudget } from "./http.js";

const AnyValue = z
  .object({
    stringValue: z.string(),
    intValue: z.union([z.string(), z.number()]),
    doubleValue: z.number(),
    boolValue: z.boolean(),
  })
  .partial();
const Attr = z.object({ key: z.string(), value: AnyValue });
const OtlpSpan = z.object({
  traceId: z.string(),
  spanId: z.string(),
  parentSpanId: z.string().optional(),
  name: z.string().optional(),
  kind: z.union([z.string(), z.number()]).optional(),
  startTimeUnixNano: z.union([z.string(), z.number()]).optional(),
  attributes: z.array(Attr).optional(),
  status: z.object({ code: z.union([z.string(), z.number()]).optional() }).optional(),
});
const ResourceSpans = z.object({
  resource: z.object({ attributes: z.array(Attr).optional() }).optional(),
  scopeSpans: z.array(z.object({ spans: z.array(OtlpSpan) })).optional(),
});
const TraceById = z.union([
  z.object({ batches: z.array(ResourceSpans) }),
  z.object({ trace: z.object({ resourceSpans: z.array(ResourceSpans) }) }),
  z.object({ resourceSpans: z.array(ResourceSpans) }),
]);
const Search = z.object({ traces: z.array(z.object({ traceID: z.string() })).optional() });

const KINDS: Record<string, SpanKind> = {
  "1": "INTERNAL",
  "2": "SERVER",
  "3": "CLIENT",
  "4": "PRODUCER",
  "5": "CONSUMER",
  SPAN_KIND_INTERNAL: "INTERNAL",
  SPAN_KIND_SERVER: "SERVER",
  SPAN_KIND_CLIENT: "CLIENT",
  SPAN_KIND_PRODUCER: "PRODUCER",
  SPAN_KIND_CONSUMER: "CONSUMER",
};

/** Tempo returns ids base64 in some encodings and hex in others; normalise to lower-case hex. */
/** Tempo's search API also drops leading zeros from hex trace ids, so short hex ids are left-padded. */
export const toHex = (id: string, bytes: number) =>
  /^[0-9a-fA-F]+$/.test(id) && id.length <= bytes * 2
    ? id.toLowerCase().padStart(bytes * 2, "0")
    : Buffer.from(id, "base64").toString("hex");

const value = (v: z.infer<typeof AnyValue>): string | number | boolean =>
  v.stringValue ?? (v.intValue !== undefined ? Number(v.intValue) : (v.doubleValue ?? v.boolValue ?? ""));

export function translate(batches: readonly z.infer<typeof ResourceSpans>[]): TraceSpan[] {
  const out: TraceSpan[] = [];
  for (const b of batches) {
    const resource = Object.fromEntries((b.resource?.attributes ?? []).map((a) => [a.key, value(a.value)]));
    const service = String(resource["service.name"] ?? "unknown");
    for (const scope of b.scopeSpans ?? []) {
      for (const s of scope.spans) {
        const attrs = Object.fromEntries((s.attributes ?? []).map((a) => [a.key, value(a.value)]));
        const code = attrs["http.response.status_code"] ?? attrs["http.status_code"];
        const parent = s.parentSpanId ? toHex(s.parentSpanId, 8) : "";
        out.push({
          id: `tempo:${toHex(s.spanId, 8)}`,
          traceId: toHex(s.traceId, 16),
          spanId: toHex(s.spanId, 8),
          parentSpanId: parent && !/^0+$/.test(parent) ? parent : null,
          service,
          spanKind: KINDS[String(s.kind ?? "1")] ?? "INTERNAL",
          statusCode: typeof code === "number" ? code : code ? Number(code) : null,
          attributes: { ...attrs, "span.name": s.name ?? "" },
        });
      }
    }
  }
  return out;
}

export class TempoTraces implements TraceQuery {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs: number,
    private readonly budget: QueryBudget,
    private readonly maxTraces = 40,
  ) {}

  async trace(traceId: string): Promise<TraceSpan[]> {
    this.budget.take();
    const body = TraceById.parse(await getJson(`${this.baseUrl}/api/traces/${traceId}`, this.timeoutMs));
    const batches =
      "batches" in body ? body.batches : "trace" in body ? body.trace.resourceSpans : body.resourceSpans;
    return translate(batches);
  }

  async search(traceql: string, range: TimeRange, limit = this.maxTraces): Promise<string[]> {
    this.budget.take();
    const url = `${this.baseUrl}/api/search?q=${encodeURIComponent(traceql)}&start=${seconds(range.from)}&end=${seconds(range.to)}&limit=${limit}`;
    return (Search.parse(await getJson(url, this.timeoutMs)).traces ?? []).map((t) => t.traceID);
  }

  async spans(
    range: TimeRange,
    filter: { service?: string; traceId?: string },
  ): Promise<QueryResult<TraceSpan>> {
    if (filter.traceId) {
      const items = await this.trace(filter.traceId);
      return { items, provenance: { adapter: "tempo", query: `trace ${filter.traceId}`, degraded: false } };
    }
    const query = filter.service ? `{ resource.service.name = "${filter.service}" }` : "{ }";
    const ids = await this.search(query, range);
    const items = (await Promise.all(ids.map((id) => this.trace(id).catch(() => [])))).flat();
    return { items, provenance: { adapter: "tempo", query, degraded: false } };
  }
}
