/**
 * Advanced-scenario observations (statement §18, §21: I, J, K, L, N, O, P and variants). Pure domain types.
 * Every text field (messages, annotations) is untrusted DATA.
 */
import type { CounterSeries } from "../observe/counters.js";
import type { SpanKind } from "./observations.js";

/** Which proxy wrote the access-log / stats record: caller sidecar, destination sidecar, or an ambient waypoint. */
export type Reporter = "source" | "destination" | "waypoint";
export type Protocol = "http1" | "http2" | "grpc";

/** Aggregated 5xx/429 access-log rows (one row per reporter × source × destination × route × status × flags). */
export interface ResponseRecord {
  readonly id: string;
  readonly firstSeen: string;
  readonly lastSeen: string;
  readonly reporter: Reporter;
  readonly source: string;
  readonly destination: string;
  readonly route: string;
  readonly status: number;
  /** Envoy response_flags ("-" = none). null = the stats/flag field is missing for this row. */
  readonly flags: string | null;
  readonly grpcStatus: number | null;
  readonly protocol: Protocol;
  readonly count: number;
  /** Sample request correlation keys carried by the row. */
  readonly traceIds: readonly string[];
  readonly requestIds: readonly string[];
}

export type ChangeSource = "git" | "gitops" | "k8s-audit" | "feature-flag";

export interface ChangeEvent {
  readonly id: string;
  readonly source: ChangeSource;
  /** When the change took effect in the cluster (sync / apply / flip). */
  readonly effectiveAt: string;
  readonly recordedAt: string;
  readonly objectKind: string;
  readonly objectName: string;
  /** Service the object configures (destination host for mesh objects). */
  readonly service: string;
  /** Changed field path; null when the content cannot be read (e.g. the commit is gone). */
  readonly field: string | null;
  readonly from: string | null;
  readonly to: string | null;
  readonly sha: string | null;
  readonly author: string | null;
  readonly committer: string | null;
  readonly coAuthors: readonly string[];
  readonly merger: string | null;
  /** Principal that applied it: GitOps controller, kubectl user / service account, flag-console user. */
  readonly appliedBy: string | null;
  readonly changeRecord: string | null;
  readonly message: string;
}

/** A sampled gauge/counter time series (1 point per step). */
export interface SignalSeries {
  readonly id: string;
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly points: readonly {
    readonly at: string;
    readonly value: number | null;
    readonly exemplarTraceId?: string | null;
  }[];
}

export interface CaseSpan {
  readonly id: string;
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string | null;
  readonly service: string;
  readonly spanKind: SpanKind;
  readonly startedAt: string;
  readonly statusCode: number | null;
  readonly attributes: Readonly<Record<string, string | number | boolean>>;
}

export interface CaseLog {
  readonly id: string;
  readonly at: string;
  readonly service: string;
  readonly level: "debug" | "info" | "warn" | "error";
  readonly message: string;
  readonly traceId: string | null;
  readonly requestId: string | null;
  readonly labels: Readonly<Record<string, string>>;
}

export interface CaseAlert {
  readonly id: string;
  readonly service: string;
  readonly sli: string;
  readonly firedAt: string;
}

export interface AdvancedCase {
  readonly id: string;
  readonly title: string;
  readonly variantOf: string | null;
  readonly window: { readonly start: string; readonly end: string };
  readonly services: readonly string[];
  /** Call graph: `from` calls `to`. */
  readonly calls: readonly { readonly from: string; readonly to: string }[];
  readonly responses: readonly ResponseRecord[];
  readonly changes: readonly ChangeEvent[];
  readonly signals: readonly SignalSeries[];
  readonly spans: readonly CaseSpan[];
  readonly logs: readonly CaseLog[];
  readonly alerts: readonly CaseAlert[];
  /** Optional 1-minute counters (per-route SLIs for gray failure). */
  readonly counters: readonly CounterSeries[];
}
