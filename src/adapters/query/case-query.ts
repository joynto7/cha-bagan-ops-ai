/**
 * A small query engine over one case's recorded telemetry, so every evidence link runs the REAL query
 * text the analysis cited (R9). It understands the subset of each language the analysis emits:
 *   PromQL   name{label="v",...}                          → signal / counter series
 *   LogQL    {k="v",...} | json | field="v" ...           → access-log rows (source/destination/reporter keys)
 *            {service="x"} |= "needle"                     → log lines (message, trace_id or x-request-id)
 *   TraceQL  { trace:id = "x" }  /  { resource.service.name = "x" }  → spans
 * Anything else is rejected with a reason rather than guessed. In CP6 the same text goes to
 * Prometheus / Loki / Tempo through the live adapters.
 */
import type { AdvancedCase } from "../../core/index.js";
import type {
  EvidenceLanguage as QueryLanguage,
  EvidenceQueryAnswer as QueryResult,
  EvidenceQueryRunner,
} from "../../ports/telemetry.js";

export class QuerySyntaxError extends Error {
  constructor(
    readonly language: string,
    readonly query: string,
    reason: string,
  ) {
    super(`${language}: ${reason}`);
  }
}

const unesc = (s: string) => s.replace(/\\"/g, '"').replace(/\\\\/g, "\\");

function matchers(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([\w.:-]+)\s*=\s*"((?:[^"\\]|\\.)*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) out[m[1]!] = unesc(m[2]!);
  return out;
}

const ACCESS_FIELDS: Record<string, (r: AdvancedCase["responses"][number]) => string> = {
  source: (r) => r.source,
  destination: (r) => r.destination,
  reporter: (r) => r.reporter,
  route: (r) => r.route,
  status: (r) => String(r.status),
  grpc_status: (r) => String(r.grpcStatus ?? ""),
  response_flags: (r) => r.flags ?? "?",
  protocol: (r) => r.protocol,
};

export function runQuery(kase: AdvancedCase, language: QueryLanguage, query: string): QueryResult {
  const q = query.trim();
  const done = (ids: string[], records: unknown[]): QueryResult => ({
    language,
    query: q,
    matched: ids.length,
    ids,
    records,
  });

  if (language === "PromQL") {
    const m = /^([a-zA-Z_:][\w:]*)\s*(\{[^}]*\})?$/.exec(q);
    if (!m) throw new QuerySyntaxError(language, q, 'expected a selector: metric_name{label="value"}');
    const want = matchers(m[2] ?? "");
    const ok = (name: string, labels: Readonly<Record<string, string>>) =>
      name === m[1] && Object.entries(want).every(([k, v]) => labels[k] === v);
    const sig = kase.signals.filter((s) => ok(s.name, s.labels));
    const ctr = kase.counters.filter((c) => ok(c.name, c.labels));
    return done([...sig.map((s) => s.id), ...ctr.map((c) => c.id)], [...sig, ...ctr]);
  }

  if (language === "LogQL") {
    const m = /^\{([^}]*)\}\s*(.*)$/.exec(q);
    if (!m) throw new QuerySyntaxError(language, q, 'expected a stream selector {label="value"}');
    const stream = matchers(m[1]!);
    const pipeline = m[2]!.trim();
    const isAccess = Object.keys(stream).some(
      (k) => k === "source" || k === "destination" || k === "reporter",
    );
    if (isAccess) {
      const filters = pipeline.startsWith("|") ? matchers(pipeline.replace(/\|\s*json\s*/, "")) : {};
      const all = { ...stream, ...filters };
      for (const k of Object.keys(all))
        if (!ACCESS_FIELDS[k]) throw new QuerySyntaxError(language, q, `unknown access-log field "${k}"`);
      const rows = kase.responses.filter((r) =>
        Object.entries(all).every(([k, v]) => ACCESS_FIELDS[k]!(r) === v),
      );
      return done(
        rows.map((r) => r.id),
        rows,
      );
    }
    const needle = /^\|=\s*"((?:[^"\\]|\\.)*)"$/.exec(pipeline);
    if (pipeline && !needle)
      throw new QuerySyntaxError(language, q, 'only a line filter |= "text" is supported');
    const text = needle ? unesc(needle[1]!) : null;
    const lines = kase.logs.filter(
      (l) =>
        Object.entries(stream).every(([k, v]) => (k === "service" ? l.service === v : l.labels[k] === v)) &&
        (text === null || l.message.includes(text) || l.traceId === text || l.requestId === text),
    );
    return done(
      lines.map((l) => l.id),
      lines,
    );
  }

  const m = /^\{\s*(.*)\s*\}$/.exec(q);
  if (!m) throw new QuerySyntaxError(language, q, 'expected { attribute = "value" }');
  const want = matchers(m[1]!);
  const spans = kase.spans.filter((s) =>
    Object.entries(want).every(([k, v]) => {
      if (k === "trace:id") return s.traceId === v;
      if (k === "resource.service.name") return s.service === v;
      if (k === "kind") return s.spanKind === v.toUpperCase();
      const attr = s.attributes[k.replace(/^span\./, "")];
      return attr !== undefined && String(attr) === v;
    }),
  );
  return done(
    spans.map((s) => s.id),
    spans,
  );
}

export class FixtureEvidenceQuery implements EvidenceQueryRunner {
  run(kase: AdvancedCase, language: QueryLanguage, query: string): QueryResult {
    return runQuery(kase, language, query);
  }
}
