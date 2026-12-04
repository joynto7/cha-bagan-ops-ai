/**
 * The platform's own traces and logs (R13), exported as OTLP/HTTP JSON to the Collector.
 * A span per pipeline stage, tool call and LLM call (see instrument.ts). Context flows through
 * AsyncLocalStorage, and incoming W3C `traceparent` headers continue a caller's trace.
 *
 * Export is batched and bounded: while the Collector is unreachable (e.g. the 90 s outage drill) the
 * buffer keeps the newest items up to a cap, counts what it drops, and reports itself degraded.
 * Retried batches carry the same span and log ids, so a backend never sees a second copy as new data.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

export type AttrValue = string | number | boolean;
export type Attrs = Readonly<Record<string, AttrValue>>;

interface SpanContext {
  readonly traceId: string;
  readonly spanId: string;
}

interface FinishedSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string | null;
  readonly name: string;
  readonly kind: number; // OTLP SpanKind: 1 internal, 2 server, 3 client
  readonly start: bigint;
  readonly end: bigint;
  readonly attributes: Attrs;
  readonly error: string | null;
}

interface LogRecord {
  readonly time: bigint;
  readonly severity: "DEBUG" | "INFO" | "WARN" | "ERROR";
  readonly body: string;
  readonly attributes: Attrs;
  readonly traceId: string | null;
  readonly spanId: string | null;
}

export interface ExportState {
  readonly endpoint: string | null;
  readonly reachable: boolean;
  readonly lastError: string | null;
  readonly lastSuccessAt: string | null;
  readonly downSince: string | null;
  readonly buffered: number;
  readonly dropped: number;
  readonly exportedSpans: number;
  readonly exportedLogs: number;
}

const SPAN_KIND = { internal: 1, server: 2, client: 3 } as const;
export type SpanKindName = keyof typeof SPAN_KIND;

const hex = (bytes: number) => randomBytes(bytes).toString("hex");
const nowNs = () => BigInt(Date.now()) * 1_000_000n + (process.hrtime.bigint() % 1_000_000n);
const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;

const otlpValue = (v: AttrValue) =>
  typeof v === "string"
    ? { stringValue: v }
    : typeof v === "boolean"
      ? { boolValue: v }
      : Number.isInteger(v)
        ? { intValue: String(v) }
        : { doubleValue: v };
const otlpAttrs = (a: Attrs) => Object.entries(a).map(([key, v]) => ({ key, value: otlpValue(v) }));

export class Tracer {
  private readonly als = new AsyncLocalStorage<SpanContext>();
  private spans: FinishedSpan[] = [];
  private logs: LogRecord[] = [];
  private timer: NodeJS.Timeout | null = null;
  private state: {
    reachable: boolean;
    lastError: string | null;
    lastSuccessAt: string | null;
    downSince: string | null;
    dropped: number;
    exportedSpans: number;
    exportedLogs: number;
  } = {
    reachable: true,
    lastError: null,
    lastSuccessAt: null,
    downSince: null,
    dropped: 0,
    exportedSpans: 0,
    exportedLogs: 0,
  };

  constructor(
    private readonly resource: Attrs,
    private readonly endpoint: string | null,
    private readonly opts: { flushMs?: number; maxBuffer?: number; echo?: boolean } = {},
  ) {}

  start() {
    if (this.endpoint && !this.timer) {
      this.timer = setInterval(() => void this.flush(), this.opts.flushMs ?? 2000);
      this.timer.unref();
    }
    return this;
  }

  current(): SpanContext | undefined {
    return this.als.getStore();
  }

  /** W3C trace context for outgoing calls and for log correlation. */
  traceparent(): string | null {
    const c = this.current();
    return c ? `00-${c.traceId}-${c.spanId}-01` : null;
  }

  /** Runs `fn` inside a new span (child of the current one, or of `parent` when given). */
  async span<T>(
    name: string,
    attributes: Attrs,
    fn: (set: (attrs: Attrs) => void) => Promise<T> | T,
    options: { kind?: SpanKindName; traceparent?: string | null } = {},
  ): Promise<T> {
    const parent = this.parentFrom(options.traceparent) ?? this.current();
    const ctx: SpanContext = { traceId: parent?.traceId ?? hex(16), spanId: hex(8) };
    const start = nowNs();
    let attrs: Record<string, AttrValue> = { ...attributes };
    const set = (more: Attrs) => {
      attrs = { ...attrs, ...more };
    };
    let error: string | null = null;
    try {
      return await this.als.run(ctx, () => fn(set));
    } catch (err) {
      error = (err as Error).message ?? String(err);
      throw err;
    } finally {
      this.record({
        traceId: ctx.traceId,
        spanId: ctx.spanId,
        parentSpanId: parent?.spanId ?? null,
        name,
        kind: SPAN_KIND[options.kind ?? "internal"],
        start,
        end: nowNs(),
        attributes: attrs,
        error,
      });
    }
  }

  /** Manual span for request hooks where `fn`-style wrapping is not possible. */
  begin(name: string, attributes: Attrs, options: { kind?: SpanKindName; traceparent?: string | null } = {}) {
    const parent = this.parentFrom(options.traceparent) ?? this.current();
    const ctx: SpanContext = { traceId: parent?.traceId ?? hex(16), spanId: hex(8) };
    this.als.enterWith(ctx);
    const start = nowNs();
    return {
      ctx,
      end: (more: Attrs = {}, error: string | null = null) =>
        this.record({
          traceId: ctx.traceId,
          spanId: ctx.spanId,
          parentSpanId: parent?.spanId ?? null,
          name,
          kind: SPAN_KIND[options.kind ?? "internal"],
          start,
          end: nowNs(),
          attributes: { ...attributes, ...more },
          error,
        }),
    };
  }

  log(severity: LogRecord["severity"], body: string, attributes: Attrs = {}) {
    const c = this.current();
    if (this.opts.echo !== false) {
      const line = `${body}${Object.keys(attributes).length ? ` ${JSON.stringify(attributes)}` : ""}`;
      if (severity === "ERROR") console.error(line);
      else if (severity === "WARN") console.warn(line);
      else console.log(line);
    }
    if (!this.endpoint) return;
    this.logs.push({
      time: nowNs(),
      severity,
      body,
      attributes,
      traceId: c?.traceId ?? null,
      spanId: c?.spanId ?? null,
    });
    this.trim();
  }

  exportState(): ExportState {
    return {
      endpoint: this.endpoint,
      ...this.state,
      buffered: this.spans.length + this.logs.length,
    };
  }

  private parentFrom(header: string | null | undefined): SpanContext | undefined {
    const m = header ? TRACEPARENT.exec(header.trim()) : null;
    if (!m || /^0+$/.test(m[1]!) || /^0+$/.test(m[2]!)) return undefined;
    return { traceId: m[1]!, spanId: m[2]! };
  }

  private record(span: FinishedSpan) {
    if (!this.endpoint) return;
    this.spans.push(span);
    this.trim();
  }

  private trim() {
    const cap = this.opts.maxBuffer ?? 5000;
    const over = this.spans.length + this.logs.length - cap;
    if (over <= 0) return;
    const fromSpans = Math.min(over, this.spans.length);
    this.spans.splice(0, fromSpans);
    this.logs.splice(0, over - fromSpans);
    this.state.dropped += over;
  }

  async flush(): Promise<void> {
    if (!this.endpoint) return;
    const spans = this.spans.splice(0, 1000);
    const logs = this.logs.splice(0, 1000);
    if (spans.length === 0 && logs.length === 0) return;
    const resource = { attributes: otlpAttrs(this.resource) };
    const scope = { name: "cha-bagan-ops-ai", version: "0.1.0" };
    try {
      if (spans.length > 0) {
        await this.post("/v1/traces", {
          resourceSpans: [
            {
              resource,
              scopeSpans: [
                {
                  scope,
                  spans: spans.map((s) => ({
                    traceId: s.traceId,
                    spanId: s.spanId,
                    ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
                    name: s.name,
                    kind: s.kind,
                    startTimeUnixNano: s.start.toString(),
                    endTimeUnixNano: s.end.toString(),
                    attributes: otlpAttrs(s.attributes),
                    status: s.error ? { code: 2, message: s.error } : { code: 1 },
                  })),
                },
              ],
            },
          ],
        });
        this.state.exportedSpans += spans.length;
      }
      if (logs.length > 0) {
        await this.post("/v1/logs", {
          resourceLogs: [
            {
              resource,
              scopeLogs: [
                {
                  scope,
                  logRecords: logs.map((l) => ({
                    timeUnixNano: l.time.toString(),
                    severityText: l.severity,
                    severityNumber: { DEBUG: 5, INFO: 9, WARN: 13, ERROR: 17 }[l.severity],
                    body: { stringValue: l.body },
                    attributes: otlpAttrs(l.attributes),
                    ...(l.traceId ? { traceId: l.traceId, spanId: l.spanId } : {}),
                  })),
                },
              ],
            },
          ],
        });
        this.state.exportedLogs += logs.length;
      }
      this.state.reachable = true;
      this.state.downSince = null;
      this.state.lastSuccessAt = new Date().toISOString();
    } catch (err) {
      // Put the batch back (same ids) for the next attempt; trim() bounds memory.
      this.spans.unshift(...spans);
      this.logs.unshift(...logs);
      this.trim();
      if (this.state.reachable) this.state.downSince = new Date().toISOString();
      this.state.reachable = false;
      this.state.lastError = (err as Error).message;
    }
  }

  private async post(path: string, body: unknown) {
    const res = await fetch(`${this.endpoint}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) throw new Error(`collector answered ${res.status}`);
  }

  async shutdown() {
    if (this.timer) clearInterval(this.timer);
    await this.flush().catch(() => undefined);
  }
}
