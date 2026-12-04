/** Self-telemetry (R13): spans per call, OTLP export, bounded buffering through a Collector outage. */
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { instrument } from "../../src/adapters/otel/instrument.js";
import { Registry } from "../../src/adapters/otel/metrics.js";
import { Tracer } from "../../src/adapters/otel/tracer.js";

let server: Server;
let endpoint = "";
let up = true;
const received: {
  path: string;
  body: {
    resourceSpans?: {
      scopeSpans: { spans: { spanId: string; name: string; parentSpanId?: string; traceId: string }[] }[];
    }[];
  };
}[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let data = "";
    req.on("data", (c: Buffer) => (data += c.toString()));
    req.on("end", () => {
      if (!up) return void res.writeHead(503).end();
      received.push({ path: req.url!, body: JSON.parse(data) });
      res.writeHead(200).end("{}");
    });
  }).listen(0);
  await new Promise((r) => server.once("listening", r));
  const a = server.address();
  endpoint = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`;
});
afterAll(() => server.close());

const spansOf = () =>
  received.flatMap((r) => r.body.resourceSpans ?? []).flatMap((r) => r.scopeSpans.flatMap((s) => s.spans));

describe("self-telemetry", () => {
  it("gives each wrapped call its own span, nested under the caller and continuing a traceparent", async () => {
    const tracer = new Tracer({ "service.name": "test" }, endpoint);
    const stage = instrument(
      tracer,
      {
        async attribute(id: string) {
          return `ok ${id}`;
        },
      },
      "stage.decide",
    );
    const parent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
    await tracer.span("POST /incidents/:id/attribution", {}, () => stage.attribute("INC-1"), {
      kind: "server",
      traceparent: parent,
    });
    await tracer.flush();
    const spans = spansOf();
    const child = spans.find((s) => s.name === "stage.decide.attribute")!;
    const root = spans.find((s) => s.name === "POST /incidents/:id/attribution")!;
    expect(root.traceId).toBe("0af7651916cd43dd8448eb211c80319c");
    expect(root.parentSpanId).toBe("b7ad6b7169203331");
    expect(child.parentSpanId).toBe(root.spanId);
  });

  it("buffers through a Collector outage, reports it, and re-sends the same span ids once", async () => {
    received.length = 0;
    const tracer = new Tracer({ "service.name": "test" }, endpoint, { maxBuffer: 100 });
    up = false;
    await tracer.span("during-outage", {}, async () => undefined);
    await tracer.flush();
    const down = tracer.exportState();
    expect(down).toMatchObject({ reachable: false, buffered: 1 });
    expect(down.downSince).not.toBeNull();
    up = true;
    await tracer.flush();
    await tracer.flush();
    const sent = spansOf().filter((s) => s.name === "during-outage");
    expect(sent).toHaveLength(1);
    expect(tracer.exportState()).toMatchObject({ reachable: true, buffered: 0, dropped: 0 });
  });

  it("bounds the buffer and counts what it drops", async () => {
    const tracer = new Tracer({ "service.name": "test" }, "http://127.0.0.1:9", { maxBuffer: 3 });
    for (let i = 0; i < 5; i++) await tracer.span(`s${i}`, {}, async () => undefined);
    expect(tracer.exportState()).toMatchObject({ buffered: 3, dropped: 2 });
  });

  it("renders Prometheus text with counters, gauges and histograms", async () => {
    const r = new Registry();
    r.counter("x_total", "x").inc({ code: "200" }, 2);
    const g = r.gauge("depth", "d");
    r.onCollect(async () => g.set(7));
    r.histogram("lat_seconds", "l", [0.1, 1]).observe(0.5, { route: "/a" });
    const text = await r.render();
    expect(text).toContain('x_total{code="200"} 2');
    expect(text).toContain("depth 7");
    expect(text).toContain('lat_seconds_bucket{route="/a",le="0.1"} 0');
    expect(text).toContain('lat_seconds_bucket{route="/a",le="+Inf"} 1');
  });
});
