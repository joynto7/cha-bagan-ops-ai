/**
 * Live LogQuery over Loki (LogQL). OTLP logs land with `service_name` as a stream label and the
 * trace id / severity as structured metadata, which Loki returns as stream labels.
 * Log text stays untrusted data (scenario Q): it is carried, never interpreted.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import type { LogLevel, LogLine } from "../../core/index.js";
import type { LogQuery, QueryResult, TimeRange } from "../../ports/telemetry.js";
import { getJson, type QueryBudget } from "./http.js";

const Streams = z.object({
  status: z.literal("success"),
  data: z.object({
    resultType: z.literal("streams"),
    result: z.array(
      z.object({
        stream: z.record(z.string(), z.string()),
        values: z.array(z.tuple([z.string(), z.string()])),
      }),
    ),
  }),
});

const LEVELS: Record<string, LogLevel> = {
  debug: "debug",
  info: "info",
  warn: "warn",
  warning: "warn",
  error: "error",
  fatal: "error",
};
const ns = (iso: string) => `${BigInt(Date.parse(iso)) * 1_000_000n}`;
const esc = (v: string) => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

export class LokiLogs implements LogQuery {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs: number,
    private readonly budget: QueryBudget,
  ) {}

  async query(logql: string, range: TimeRange, limit = 1000) {
    this.budget.take();
    const url = `${this.baseUrl}/loki/api/v1/query_range?query=${encodeURIComponent(logql)}&start=${ns(range.from)}&end=${ns(range.to)}&limit=${limit}&direction=forward`;
    return Streams.parse(await getJson(url, this.timeoutMs)).data.result;
  }

  async lines(service: string, range: TimeRange, contains?: string): Promise<QueryResult<LogLine>> {
    const query = `{service_name="${esc(service)}"}${contains ? ` |= "${esc(contains)}"` : ""}`;
    const items: LogLine[] = [];
    for (const s of await this.query(query, range)) {
      for (const [t, message] of s.values) {
        const level =
          LEVELS[(s.stream["severity_text"] ?? s.stream["detected_level"] ?? "info").toLowerCase()] ?? "info";
        const traceId = s.stream["trace_id"] ?? s.stream["traceid"] ?? null;
        items.push({
          // Stable id from content and time: a re-sent copy of the same record maps to the same id.
          id: `loki:${createHash("sha1").update(`${t}|${service}|${message}`).digest("hex").slice(0, 16)}`,
          timestamp: new Date(Number(BigInt(t) / 1_000_000n)).toISOString(),
          service: s.stream["service_name"] ?? service,
          level,
          message,
          traceId: traceId && traceId.length > 0 ? traceId : null,
        });
      }
    }
    // Duplicates from a retried export collapse onto one record (no double-counting).
    const unique = [...new Map(items.map((l) => [l.id, l])).values()];
    return { items: unique, provenance: { adapter: "loki", query, degraded: false } };
  }
}
