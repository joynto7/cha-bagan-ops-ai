/**
 * Mechanism-based attribution (R2). A cause is claimed only when the failure MECHANISM (proxy flag →
 * failure mode → config field family) points at a specific changed field, and the claim rests on at
 * least one metric, one log line and one trace span. Recency alone never attributes.
 *
 * Outcomes:
 *  - attributed    "caused by"        mechanism + full evidence + one best candidate
 *  - needs_review  "correlated with"  a candidate fits, but evidence is partial or ambiguous
 *  - declined                          nothing supports an object/field/value; missing evidence named
 */
import type { Assessment } from "../assess.js";
import type { FailureMode, MechanismConfig, MechanismField, PlatformConfig } from "../model/config.js";
import type { ConfigRevision, MetricSeries, ObservationSet, TraceSpan } from "../model/observations.js";

/** What the Reasoning port read from the proxy logs (classification happens in an adapter). */
export interface LogReading {
  readonly mode: FailureMode;
  readonly citedIds: readonly string[];
  readonly rationale: string;
}

export type EvidenceRole = "distinguishing" | "leading" | "supporting";

export interface EvidenceLink {
  readonly kind: "metric" | "log" | "span" | "revision";
  readonly id: string;
  readonly role: EvidenceRole;
  readonly summary: string;
}

export interface ChangeEventRef {
  readonly revisionId: string;
  readonly source: string;
  readonly repository: string;
  readonly path: string;
  readonly commitSha: string | null;
  readonly author: string;
  readonly merger: string | null;
  readonly committedAt: string;
  readonly mergedAt: string | null;
  readonly syncedAt: string | null;
  readonly message: string;
  readonly isEmergency: boolean;
}

export interface CauseClaim {
  readonly objectKind: string;
  readonly objectName: string;
  readonly field: string;
  readonly previousValue: string;
  readonly currentValue: string;
  readonly change: ChangeEventRef;
}

export interface RuledOut {
  readonly alternative: string;
  readonly reason: string;
  readonly evidence: readonly string[];
}

export interface Attribution {
  readonly outcome: "attributed" | "needs_review" | "declined";
  readonly wording: "caused by" | "correlated with" | null;
  readonly failureMode: FailureMode;
  readonly mechanism: string | null;
  readonly flags: readonly string[];
  readonly destinations: readonly string[];
  readonly cause: CauseClaim | null;
  /** Other fields changed by the same change event (contributing, not separate causes). */
  readonly related: readonly CauseClaim[];
  readonly distinguishingMetric: string | null;
  readonly leadingIndicator: string | null;
  readonly evidence: readonly EvidenceLink[];
  readonly ruledOut: readonly RuledOut[];
  readonly missingEvidence: readonly string[];
  readonly statement: string;
}

const FLAG_ATTRIBUTE = "envoy.response_flags";
const PEER_ATTRIBUTE = "peer.service";

/** `outbound|8080||ledger-service.ledger.svc.cluster.local` → `ledger-service`; plain names pass through. */
export function hostOf(value: string): string {
  const afterPipes = value.includes("||") ? value.slice(value.lastIndexOf("||") + 2) : value;
  return afterPipes.split(".")[0] ?? afterPipes;
}

const effectiveAt = (r: ConfigRevision) => r.syncedAt ?? r.mergedAt ?? r.committedAt;

function claimOf(r: ConfigRevision): CauseClaim {
  return {
    objectKind: r.objectKind,
    objectName: r.objectName,
    field: r.field,
    previousValue: r.previousValue,
    currentValue: r.currentValue,
    change: {
      revisionId: r.id,
      source: r.source,
      repository: r.repository,
      path: r.path,
      commitSha: r.commitSha,
      author: r.author,
      merger: r.merger,
      committedAt: r.committedAt,
      mergedAt: r.mergedAt,
      syncedAt: r.syncedAt,
      message: r.message,
      isEmergency: r.isEmergency,
    },
  };
}

const describeChange = (r: ConfigRevision) =>
  `${r.objectKind}/${r.objectName} ${r.field} ${r.previousValue} → ${r.currentValue}` +
  (r.commitSha ? ` (commit ${r.commitSha})` : ` (${r.id})`);

function flagsOf(span: TraceSpan): string[] {
  const raw = span.attributes[FLAG_ATTRIBUTE];
  return typeof raw === "string" && raw !== "-" ? raw.split(",") : [];
}

function seriesTouches(series: MetricSeries, hosts: ReadonlySet<string>): boolean {
  return Object.values(series.labels).some((v) => hosts.has(hostOf(v)));
}

function showsEffect(series: MetricSeries, field: MechanismField): boolean {
  return field.when === "zero" ? series.value === 0 : series.value > 0;
}

function modeForFlags(
  flags: readonly string[],
  mechanisms: readonly MechanismConfig[],
): MechanismConfig | null {
  return mechanisms.find((m) => m.flags.some((f) => flags.includes(f))) ?? null;
}

export function attribute(
  set: ObservationSet,
  assessment: Assessment,
  logs: LogReading,
  config: PlatformConfig,
): Attribution {
  const { mechanisms, upstreamHealth } = config.attribution;
  const missing: string[] = [];
  const evidence: EvidenceLink[] = [];

  // 1. Mechanism: failing CLIENT spans carry the proxy flag; logs are read by the Reasoning port.
  const failingClient = set.spans.filter((s) => s.spanKind === "CLIENT" && (s.statusCode ?? 0) >= 500);
  const spanFlags = [...new Set(failingClient.flatMap(flagsOf))];
  const spanMechanism = modeForFlags(spanFlags, mechanisms);
  const logMechanism = mechanisms.find((m) => m.mode === logs.mode) ?? null;
  const mechanism = spanMechanism ?? logMechanism;
  const failureMode: FailureMode = mechanism?.mode ?? logs.mode;

  if (!mechanism) {
    missing.push(
      logs.mode === "upstream_error"
        ? "the proxy reports a genuine upstream error, which no configuration field explains"
        : "no proxy response flag (UO/UH/UT/RL) in the failing spans or log lines",
    );
    return declined(failureMode, spanFlags, [], evidence, missing, assessment);
  }

  // 2. Destinations: who the failing calls were going to (span peer + metric cluster labels).
  const peers = failingClient
    .map((s) => s.attributes[PEER_ATTRIBUTE])
    .filter((v): v is string => typeof v === "string");
  const mechanismMetrics = new Set(mechanism.fields.map((f) => f.metric));
  const clusterHosts = set.metrics
    .filter((m) => mechanismMetrics.has(m.name))
    .flatMap((m) =>
      Object.values(m.labels)
        .filter((v) => v.includes("||"))
        .map(hostOf),
    );
  const hosts = new Set([...peers, ...clusterHosts]);

  // 3. Candidate changes: right object kind, field in the mechanism's family, about a destination,
  //    effective before the window ended. Ranked by field order (root limit first), never by recency.
  const windowEnd = Date.parse(set.window.end);
  const candidates = set.revisions
    .map((r) => {
      const fieldIndex = mechanism.fields.findIndex((f) => r.field.includes(f.match));
      const aboutDestination =
        hosts.has(r.objectName) || hosts.has(r.currentValue) || hosts.has(r.previousValue);
      const ok =
        fieldIndex >= 0 &&
        mechanism.objectKinds.includes(r.objectKind) &&
        aboutDestination &&
        Date.parse(effectiveAt(r)) <= windowEnd;
      return { r, fieldIndex, ok };
    })
    .filter((c) => c.ok)
    // Root limit first; within the same field the LATER effective revision is the operative value (#50).
    .sort(
      (a, b) => a.fieldIndex - b.fieldIndex || Date.parse(effectiveAt(b.r)) - Date.parse(effectiveAt(a.r)),
    );

  // 4. Evidence: metric (distinguishing / leading), log lines, failing spans.
  const effectSeries = mechanism.fields.flatMap((f) =>
    set.metrics
      .filter((m) => m.name === f.metric && seriesTouches(m, hosts) && showsEffect(m, f))
      .map((m) => ({ f, m })),
  );
  const distinguishing = effectSeries[0] ?? null;
  const leading = effectSeries.find((e) => e.m.name !== distinguishing?.m.name) ?? null;
  if (distinguishing)
    evidence.push({
      kind: "metric",
      id: distinguishing.m.id,
      role: "distinguishing",
      summary: `${distinguishing.m.name} = ${distinguishing.m.value} on ${[...hosts].join(", ")}`,
    });
  if (leading)
    evidence.push({
      kind: "metric",
      id: leading.m.id,
      role: "leading",
      summary: `${leading.m.name} = ${leading.m.value} (leading indicator)`,
    });
  if (!distinguishing)
    missing.push(
      `no metric series (${[...mechanismMetrics].join(" / ")}) shows the ${mechanism.mode} effect`,
    );

  const logIds = logs.mode === mechanism.mode ? logs.citedIds : [];
  for (const id of logIds) evidence.push({ kind: "log", id, role: "supporting", summary: logs.rationale });
  if (logIds.length === 0) missing.push(`no log line shows the ${mechanism.flags.join("/")} flag`);

  const flagged = failingClient.filter((s) => flagsOf(s).some((f) => mechanism.flags.includes(f)));
  for (const s of flagged)
    evidence.push({
      kind: "span",
      id: s.id,
      role: "supporting",
      summary: `${s.service} → ${String(s.attributes[PEER_ATTRIBUTE] ?? "?")} ${s.statusCode} ${flagsOf(s).join(",")}`,
    });
  if (flagged.length === 0)
    missing.push(`no failing CLIENT span carries the ${mechanism.flags.join("/")} flag`);

  if (candidates.length === 0) {
    missing.push(
      `no configuration change to ${mechanism.objectKinds.join("/")} fields (${mechanism.fields.map((f) => f.match).join(", ")}) ` +
        `for ${[...hosts].join(", ") || "the failing destination"} took effect before ${set.window.end}`,
    );
    return declined(failureMode, spanFlags, [...hosts], evidence, missing, assessment, mechanism);
  }

  const best = candidates[0]!.r;
  const related = candidates
    .slice(1)
    .filter((c) => c.r.commitSha !== null && c.r.commitSha === best.commitSha)
    .map((c) => claimOf(c.r));
  evidence.push({ kind: "revision", id: best.id, role: "supporting", summary: describeChange(best) });

  // 5. Ruled-out alternatives: other changes in view, and "the upstream is down".
  const ruledOut = ruleOut(set, mechanism, mechanisms, best, related, hosts, upstreamHealth, spanFlags);

  // Ambiguity: two candidates on different objects at the same rank.
  const rival = candidates.find(
    (c) => c.r !== best && c.fieldIndex === candidates[0]!.fieldIndex && c.r.objectName !== best.objectName,
  );
  if (rival) missing.push(`two objects fit equally: ${describeChange(best)} and ${describeChange(rival.r)}`);
  // #50: an earlier revision of the same object and field is a rival, not a silent duplicate.
  const revised = candidates.find(
    (c) =>
      c.r !== best &&
      c.r.objectName === best.objectName &&
      c.r.field === best.field &&
      c.r.currentValue !== best.currentValue &&
      (c.r.commitSha === null || c.r.commitSha !== best.commitSha),
  );
  if (revised)
    missing.push(
      `the same field was revised more than once: ${describeChange(revised.r)} then ${describeChange(best)}`,
    );

  const complete = missing.length === 0 && ruledOut.length > 0;
  if (ruledOut.length === 0) missing.push("no alternative could be ruled out with evidence");
  const cause = claimOf(best);
  const wording = complete ? "caused by" : "correlated with";
  const statement =
    `${failureMode} ${wording} ${describeChange(best)}` +
    `, authored by ${best.author}${best.merger ? `, merged by ${best.merger}` : ""}` +
    `, committed ${best.committedAt}${best.syncedAt ? `, synced ${best.syncedAt}` : ""}.` +
    (complete ? "" : ` Review requested: ${missing.join("; ")}.`);

  return {
    outcome: complete ? "attributed" : "needs_review",
    wording,
    failureMode,
    mechanism: mechanism.meaning,
    flags: spanFlags,
    destinations: [...hosts],
    cause,
    related,
    distinguishingMetric: distinguishing?.m.name ?? null,
    leadingIndicator: leading?.m.name ?? null,
    evidence,
    ruledOut,
    missingEvidence: missing,
    statement,
  };
}

function ruleOut(
  set: ObservationSet,
  mechanism: MechanismConfig,
  mechanisms: readonly MechanismConfig[],
  best: ConfigRevision,
  related: readonly CauseClaim[],
  hosts: ReadonlySet<string>,
  health: PlatformConfig["attribution"]["upstreamHealth"],
  observedFlags: readonly string[],
): RuledOut[] {
  const out: RuledOut[] = [];
  const relatedIds = new Set(related.map((c) => c.change.revisionId));

  for (const r of set.revisions) {
    if (r.id === best.id || relatedIds.has(r.id)) continue;
    const owner = mechanisms.find((m) => m.fields.some((f) => r.field.includes(f.match)));
    const reason = owner
      ? owner.mode === mechanism.mode
        ? `same failure family but not on the failing destination (${[...hosts].join(", ")})`
        : `a ${r.field} change produces ${owner.mode} (${owner.flags.join("/")}), and no ${owner.flags.join("/")} flag was observed`
      : `the changed field is outside every mechanism that explains ${mechanism.flags.join("/")}`;
    out.push({ alternative: describeChange(r), reason, evidence: [r.id] });
  }

  // "The upstream is down" vs "a limit we configured": ready replicas and no ejections.
  const ready = set.metrics.filter((m) => m.name === health.replicasReady && seriesTouches(m, hosts));
  const ejections = set.metrics.filter((m) => m.name === health.ejections && seriesTouches(m, hosts));
  const readyCount = ready.reduce((n, m) => n + m.value, 0);
  const ejected = ejections.reduce((n, m) => n + m.value, 0);
  if (mechanism.mode !== "host_ejection" && ready.length > 0 && readyCount > 0 && ejected === 0)
    out.push({
      alternative: `${[...hosts].join(", ")} is down`,
      reason: `${health.replicasReady} = ${readyCount}${ejections.length > 0 ? `, ${health.ejections} = 0` : ""}: the upstream is healthy and is being limited by configuration`,
      evidence: [...ready, ...ejections].map((m) => m.id),
    });

  // Other 503 mechanisms whose flags never appeared.
  for (const m of mechanisms) {
    if (m.mode === mechanism.mode || m.flags.some((f) => observedFlags.includes(f))) continue;
    if (out.some((o) => o.reason.includes(`produces ${m.mode}`))) continue;
    if (m.mode === "deadline_exceeded" || m.mode === "host_ejection")
      out.push({
        alternative: m.meaning,
        reason: `no ${m.flags.join("/")} flag in any failing span or log line`,
        evidence: [],
      });
  }
  return out;
}

function declined(
  failureMode: FailureMode,
  flags: readonly string[],
  destinations: readonly string[],
  evidence: readonly EvidenceLink[],
  missing: readonly string[],
  assessment: Assessment,
  mechanism?: MechanismConfig,
): Attribution {
  const crash = assessment.blastRadius.crashLooping;
  const extra =
    crash.length > 0
      ? ` Observed instead: ${crash.join(", ")} in CrashLoopBackOff (an instance fault, not a configuration change).`
      : "";
  return {
    outcome: "declined",
    wording: null,
    failureMode,
    mechanism: mechanism?.meaning ?? null,
    flags,
    destinations,
    cause: null,
    related: [],
    distinguishingMetric: null,
    leadingIndicator: null,
    evidence,
    ruledOut: [],
    missingEvidence: missing,
    statement: `Attribution declined: ${missing.join("; ")}.${extra} Human review requested.`,
  };
}
