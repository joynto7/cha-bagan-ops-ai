/**
 * Live MetricsQuery over Prometheus (PromQL HTTP API). Anti-corruption layer: the Prometheus matrix
 * format is validated and translated into domain MetricSeries here. Each sample becomes one series
 * window (previous sample → this sample) so evidence keeps its timestamps.
 */
import { z } from "zod";
import type { MetricSeries } from "../../core/index.js";
import type { MetricsQuery, QueryResult, TimeRange } from "../../ports/telemetry.js";
import { getJson, seconds, type QueryBudget } from "./http.js";

const Matrix = z.object({
  status: z.literal("success"),
  data: z.object({
    resultType: z.string(),
    result: z.array(
      z.object({
        metric: z.record(z.string(), z.string()),
        values: z.array(z.tuple([z.number(), z.string()])).optional(),
        value: z.tuple([z.number(), z.string()]).optional(),
      }),
    ),
  }),
});

const Exemplars = z.object({
  status: z.literal("success"),
  data: z.array(
    z.object({
      seriesLabels: z.record(z.string(), z.string()),
      exemplars: z.array(
        z.object({ labels: z.record(z.string(), z.string()), value: z.string(), timestamp: z.number() }),
      ),
    }),
  ),
});

const esc = (v: string) => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
export const promSelector = (name: string, labels: Readonly<Record<string, string>>) =>
  `${name}{${Object.entries(labels)
    .map(([k, v]) => `${k}="${esc(v)}"`)
    .join(",")}}`;

export class PrometheusMetrics implements MetricsQuery {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs: number,
    private readonly budget: QueryBudget,
  ) {}

  /** The query a UI evidence link opens in Prometheus. */
  link(query: string, range: TimeRange) {
    const hours = Math.max(1, Math.ceil((seconds(range.to) - seconds(range.from)) / 3600));
    return `${this.baseUrl}/graph?g0.expr=${encodeURIComponent(query)}&g0.range_input=${hours}h&g0.end_input=${encodeURIComponent(range.to)}`;
  }

  async instant(query: string): Promise<{ labels: Record<string, string>; value: number }[]> {
    this.budget.take();
    const body = Matrix.parse(
      await getJson(`${this.baseUrl}/api/v1/query?query=${encodeURIComponent(query)}`, this.timeoutMs),
    );
    return body.data.result.map((r) => ({ labels: r.metric, value: Number(r.value?.[1] ?? NaN) }));
  }

  async rangeQuery(query: string, range: TimeRange, stepSeconds?: number) {
    this.budget.take();
    const span = Math.max(1, seconds(range.to) - seconds(range.from));
    const step = stepSeconds ?? Math.max(5, Math.ceil(span / 300));
    const url = `${this.baseUrl}/api/v1/query_range?query=${encodeURIComponent(query)}&start=${seconds(range.from)}&end=${seconds(range.to)}&step=${step}`;
    return Matrix.parse(await getJson(url, this.timeoutMs)).data.result;
  }

  async exemplars(query: string, range: TimeRange) {
    this.budget.take();
    const url = `${this.baseUrl}/api/v1/query_exemplars?query=${encodeURIComponent(query)}&start=${seconds(range.from)}&end=${seconds(range.to)}`;
    return Exemplars.parse(await getJson(url, this.timeoutMs)).data;
  }

  async series(
    name: string,
    labels: Readonly<Record<string, string>>,
    range: TimeRange,
  ): Promise<QueryResult<MetricSeries>> {
    const query = promSelector(name, labels);
    const result = await this.rangeQuery(query, range);
    const items: MetricSeries[] = [];
    for (const r of result) {
      const { __name__: metricName = name, ...rest } = r.metric;
      const values = r.values ?? [];
      values.forEach(([ts, v], i) => {
        const prev = i > 0 ? values[i - 1]![0] : ts;
        items.push({
          id: `prom:${metricName}{${Object.entries(rest)
            .map(([k, x]) => `${k}=${x}`)
            .join(",")}}@${ts}`,
          name: metricName,
          labels: rest,
          windowStart: new Date(prev * 1000).toISOString(),
          windowEnd: new Date(ts * 1000).toISOString(),
          value: Number(v),
        });
      });
    }
    return { items, provenance: { adapter: "prometheus", query, degraded: false } };
  }
}
