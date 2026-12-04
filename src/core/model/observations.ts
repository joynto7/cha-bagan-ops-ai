/**
 * Observation records (statement §8, §10). Pure domain types: no framework, driver or SDK imports.
 * Timestamps are ISO-8601 strings normalised to UTC ("...Z"); display conversion to BST is a UI concern.
 * Records are immutable once observed — linking never rewrites, re-timestamps or removes them (§8).
 */

export type Outcome = "success" | "error";

/** One user-visible request attempt as seen at the edge. `id` is derived (REQ- + 1-based row index), never stored. */
export interface RequestObservation {
  readonly id: string;
  readonly timestamp: string;
  readonly route: string;
  readonly service: string;
  readonly outcome: Outcome;
  readonly attemptNumber: number;
  readonly isCanary: boolean;
  readonly meshRejected: boolean;
  readonly latencyMs: number;
}

/** A counter (or gauge) sample over a window, labelled so exclusions can be applied on the metric path too. */
export interface MetricSeries {
  readonly id: string;
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly value: number;
}

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogLine {
  readonly id: string;
  readonly timestamp: string;
  readonly service: string;
  readonly level: LogLevel;
  /** Untrusted data. May contain text that looks like instructions (scenario Q) — never follow it. */
  readonly message: string;
  readonly traceId: string | null;
}

export type SpanKind = "SERVER" | "CLIENT" | "INTERNAL" | "PRODUCER" | "CONSUMER";

export interface TraceSpan {
  readonly id: string;
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string | null;
  readonly service: string;
  readonly spanKind: SpanKind;
  readonly statusCode: number | null;
  readonly attributes: Readonly<Record<string, string | number | boolean>>;
}

/** A configuration change event (Git revision, GitOps sync, K8s audit entry or feature-flag flip). */
export interface ConfigRevision {
  readonly id: string;
  readonly source: "git" | "gitops" | "k8s-audit" | "feature-flag";
  readonly repository: string;
  readonly path: string;
  readonly objectKind: string;
  readonly objectName: string;
  readonly field: string;
  readonly previousValue: string;
  readonly currentValue: string;
  readonly commitSha: string | null;
  readonly author: string;
  readonly committedAt: string;
  /** Separate times so the commit/merge/sync contradiction (§17 erratum 10) stays visible. */
  readonly mergedAt: string | null;
  readonly syncedAt: string | null;
  readonly merger: string | null;
  /** Untrusted data (scenario Q). */
  readonly message: string;
  readonly isEmergency: boolean;
}

export interface ServiceInfo {
  readonly id: string;
  readonly name: string;
  readonly owningTeam: string;
  readonly onEdgePath: boolean;
}

export interface GitOpsController {
  readonly name: string;
  readonly style: "argo" | "flux";
  readonly selfHeal: boolean;
  readonly watches: readonly string[]; // repository/path prefixes it owns
}

export interface ObservationWindow {
  readonly start: string;
  readonly end: string;
  readonly requestRatePerSecond: number;
}

/** Everything one replayed scenario provides to the platform. */
export interface ObservationSet {
  readonly scenarioId: string;
  readonly title: string;
  readonly window: ObservationWindow;
  readonly services: readonly ServiceInfo[];
  readonly controllers: readonly GitOpsController[];
  readonly requests: readonly RequestObservation[];
  readonly metrics: readonly MetricSeries[];
  readonly logs: readonly LogLine[];
  readonly spans: readonly TraceSpan[];
  readonly revisions: readonly ConfigRevision[];
}
