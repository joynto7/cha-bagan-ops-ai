/**
 * Correlation (R9). Evidence is retrieved BY QUERY: every evidence item carries the PromQL / LogQL / TraceQL
 * that reproduces it, and the API executes that same text, so an evidence link opens the real query.
 * Signals are joined by trace_id, x-request-id, metric exemplars and normalised service labels; every join
 * that cannot be made is reported as a gap rather than silently dropped. CLIENT spans with no SERVER child
 * (orphans) are evidence that a call never reached its callee. The analysis bounds its own query load.
 */
import { hostOf } from "../attribution/attribute.js";
import type { Classification } from "../attribution/classify.js";
import type { AdvancedCase, CaseSpan } from "../model/advanced.js";
import type { PlatformConfig } from "../model/config.js";

export type QueryLanguage = "PromQL" | "LogQL" | "TraceQL";

export interface EvidenceQuery {
  readonly id: string;
  readonly language: QueryLanguage;
  readonly text: string;
  readonly purpose: string;
  readonly executed: boolean;
}

export interface EvidenceItem {
  readonly id: string;
  readonly kind: "access" | "metric" | "log" | "span" | "change";
  readonly refIds: readonly string[];
  readonly summary: string;
  readonly queryId: string | null;
}

export interface JoinReport {
  readonly key: "trace_id" | "x_request_id" | "exemplar" | "service_label";
  readonly attempted: number;
  readonly joined: number;
  readonly gaps: readonly string[];
}

export interface OrphanSpans {
  readonly caller: string;
  readonly callee: string;
  readonly count: number;
  readonly flags: readonly string[];
  readonly spanIds: readonly string[];
  readonly reading: string;
}

export interface Correlation {
  readonly queries: readonly EvidenceQuery[];
  readonly budget: {
    readonly max: number;
    readonly planned: number;
    readonly executed: number;
    readonly skipped: number;
  };
  readonly joins: readonly JoinReport[];
  readonly orphans: readonly OrphanSpans[];
  readonly evidence: readonly EvidenceItem[];
  readonly gaps: readonly string[];
  readonly normalisedServices: readonly { readonly raw: string; readonly service: string }[];
}

const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
const sel = (labels: Readonly<Record<string, string>>) =>
  `{${Object.entries(labels)
    .map(([k, v]) => `${k}="${esc(v)}"`)
    .join(",")}}`;

/** Normalise a service label value: FQDNs and Envoy cluster names collapse to the short service name. */
export const normaliseService = (raw: string) => hostOf(raw);

export function correlate(kase: AdvancedCase, cls: Classification, config: PlatformConfig): Correlation {
  const planned: Omit<EvidenceQuery, "executed">[] = [];
  const evidence: EvidenceItem[] = [];
  const gaps: string[] = [];
  const plan = (language: QueryLanguage, text: string, purpose: string) => {
    const existing = planned.find((p) => p.language === language && p.text === text);
    if (existing) return existing.id;
    const id = `Q${planned.length + 1}`;
    planned.push({ id, language, text, purpose });
    return id;
  };

  // 1. Access-log rows behind each classified group (LogQL over the proxies' access logs).
  for (const g of cls.groups) {
    const q = plan(
      "LogQL",
      `{source="${esc(g.source)}",destination="${esc(g.destination)}"} | json | ` +
        (g.grpcStatus !== null ? `grpc_status="${g.grpcStatus}"` : `status="${g.status}"`) +
        ` | response_flags="${g.flags}"`,
      `${g.classId}: ${g.count} failures at reporter=${g.reporters.join("+")}`,
    );
    evidence.push({
      id: `E-access-${evidence.length + 1}`,
      kind: "access",
      refIds: g.rowIds,
      summary: `${g.count}× ${g.status} ${g.flags === "-" ? "(no flag)" : g.flags} ${g.source} → ${g.destination} ${g.route}, reported by ${g.reporters.join(" + ")}`,
      queryId: q,
    });
  }

  // 2. Metric series (PromQL).
  for (const s of kase.signals) {
    const nonNull = s.points.filter((p) => p.value !== null);
    const peak = nonNull.length ? Math.max(...nonNull.map((p) => p.value!)) : null;
    const q = plan("PromQL", `${s.name}${sel(s.labels)}`, `series ${s.name}`);
    evidence.push({
      id: `E-metric-${evidence.length + 1}`,
      kind: "metric",
      refIds: [s.id],
      summary: `${s.name}${sel(s.labels)} peak ${peak ?? "no data"}${nonNull.length < s.points.length ? ` (${s.points.length - nonNull.length} missing scrapes)` : ""}`,
      queryId: q,
    });
  }

  // 3. Spans of failing traces (TraceQL) and error logs (LogQL).
  const failing = kase.spans.filter((s) => (s.statusCode ?? 0) >= 500 || flagsOf(s).length > 0);
  for (const s of failing) {
    const q = plan("TraceQL", `{ trace:id = "${esc(s.traceId)}" }`, `trace of a failing call`);
    evidence.push({
      id: `E-span-${evidence.length + 1}`,
      kind: "span",
      refIds: [s.id],
      summary:
        `${s.spanKind} ${s.service}${peer(s) ? ` → ${peer(s)}` : ""} ${s.statusCode ?? ""} ${flagsOf(s).join(",")}`.trim(),
      queryId: q,
    });
  }
  for (const l of kase.logs.filter((l) => l.level === "error" || l.level === "warn")) {
    const needle = l.traceId ?? l.requestId;
    const q = plan(
      "LogQL",
      `{service="${esc(l.service)}"}${needle ? ` |= "${esc(needle)}"` : ` |= "${esc(l.message.slice(0, 40))}"`}`,
      `log line from ${l.service}`,
    );
    evidence.push({
      id: `E-log-${evidence.length + 1}`,
      kind: "log",
      refIds: [l.id],
      summary: `${l.service} ${l.level}: ${l.message.slice(0, 120)}`,
      queryId: q,
    });
  }
  for (const c of kase.changes)
    evidence.push({
      id: `E-change-${evidence.length + 1}`,
      kind: "change",
      refIds: [c.id],
      summary: `${c.source}: ${c.objectKind}/${c.objectName} ${c.field ?? "(unreadable)"}`,
      queryId: null,
    });

  // Budget: queries beyond the bound are not executed; their evidence is reported as not retrieved.
  const max = config.correlate.maxQueries;
  const queries = planned.map((p, i) => ({ ...p, executed: i < max }));
  const skipped = Math.max(0, planned.length - max);
  if (skipped > 0)
    gaps.push(
      `query budget of ${max} reached: ${skipped} lower-priority queries were not run (evidence marked not retrieved)`,
    );

  // 4. Joins.
  const spanTraces = new Set(kase.spans.map((s) => s.traceId));
  const failingRows = kase.responses.filter((r) => cls.groups.some((g) => g.rowIds.includes(r.id)));
  const failTraces = [...new Set(failingRows.flatMap((r) => r.traceIds))];
  const traceJoined = failTraces.filter((t) => spanTraces.has(t));
  const traceGaps: string[] = [];
  if (failTraces.length > traceJoined.length)
    traceGaps.push(
      `${failTraces.length - traceJoined.length} of ${failTraces.length} failing trace IDs have no spans (sampled out or dropped)`,
    );

  const spanRequestIds = new Map<string, string>();
  for (const s of kase.spans) {
    const rid = s.attributes["http.request_id"] ?? s.attributes["x-request-id"];
    if (typeof rid === "string") spanRequestIds.set(rid, s.traceId);
  }
  const rowRequestIds = new Set(failingRows.flatMap((r) => r.requestIds));
  const logsNoTrace = kase.logs.filter((l) => !l.traceId);
  const recovered = logsNoTrace.filter(
    (l) => l.requestId && (spanRequestIds.has(l.requestId) || rowRequestIds.has(l.requestId)),
  );
  const unjoinable = logsNoTrace.filter((l) => !recovered.includes(l));
  const ridGaps: string[] = [];
  if (unjoinable.length > 0)
    ridGaps.push(
      `${unjoinable.length} log line(s) carry neither a trace_id nor a known x-request-id: not joined`,
    );

  const exemplars = kase.signals.flatMap((s) =>
    s.points.filter((p) => p.exemplarTraceId).map((p) => ({ series: s.id, trace: p.exemplarTraceId! })),
  );
  const exemplarJoined = exemplars.filter((e) => spanTraces.has(e.trace));
  const exGaps: string[] = [];
  if (exemplars.length > exemplarJoined.length)
    exGaps.push(
      `${exemplars.length - exemplarJoined.length} exemplar(s) point at traces that were not retained`,
    );

  const raw = new Set<string>();
  for (const s of kase.signals)
    for (const k of config.correlate.serviceAliases) if (s.labels[k]) raw.add(s.labels[k]);
  for (const s of kase.spans)
    for (const k of config.correlate.serviceAliases) {
      const v = s.attributes[k];
      if (typeof v === "string") raw.add(v);
    }
  const known = new Set(kase.services);
  const normalisedServices = [...raw].map((r) => ({ raw: r, service: normaliseService(r) }));
  const labelUnknown = normalisedServices.filter((n) => !known.has(n.service));
  const labelGaps = labelUnknown.map((n) => `label value "${n.raw}" does not normalise to a known service`);

  const joins: JoinReport[] = [
    { key: "trace_id", attempted: failTraces.length, joined: traceJoined.length, gaps: traceGaps },
    { key: "x_request_id", attempted: logsNoTrace.length, joined: recovered.length, gaps: ridGaps },
    { key: "exemplar", attempted: exemplars.length, joined: exemplarJoined.length, gaps: exGaps },
    {
      key: "service_label",
      attempted: normalisedServices.length,
      joined: normalisedServices.length - labelUnknown.length,
      gaps: labelGaps,
    },
  ];
  gaps.push(...joins.flatMap((j) => j.gaps));

  return {
    queries,
    budget: { max, planned: planned.length, executed: Math.min(max, planned.length), skipped },
    joins,
    orphans: orphanClientSpans(kase.spans),
    evidence,
    gaps,
    normalisedServices: normalisedServices.filter((n) => n.raw !== n.service),
  };
}

function flagsOf(s: CaseSpan): string[] {
  const raw = s.attributes["envoy.response_flags"];
  return typeof raw === "string" && raw !== "-" ? raw.split(",") : [];
}
function peer(s: CaseSpan): string | null {
  const p = s.attributes["peer.service"];
  return typeof p === "string" ? normaliseService(p) : null;
}

/** CLIENT spans with no SERVER child in the callee: the call never reached it (local reply or network). */
export function orphanClientSpans(spans: readonly CaseSpan[]): OrphanSpans[] {
  const children = new Set(
    spans.filter((s) => s.spanKind === "SERVER").map((s) => `${s.traceId}/${s.parentSpanId}`),
  );
  const orphans = spans.filter((s) => s.spanKind === "CLIENT" && !children.has(`${s.traceId}/${s.spanId}`));
  const groups = new Map<string, CaseSpan[]>();
  for (const s of orphans) {
    const key = `${s.service}→${peer(s) ?? "?"}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  return [...groups.entries()].map(([key, list]) => {
    const [caller, callee] = key.split("→") as [string, string];
    const flags = [...new Set(list.flatMap(flagsOf))];
    return {
      caller,
      callee,
      count: list.length,
      flags,
      spanIds: list.map((s) => s.id),
      reading:
        `${list.length} CLIENT span(s) ${caller} → ${callee} have no SERVER span in ${callee}: the calls never reached it` +
        (flags.length ? ` — the caller-side proxy answered locally (${flags.join(",")})` : ""),
    };
  });
}
