/**
 * Application-owned persistence ports. Observations are ingested once and every recompute reads
 * them back from here (no re-ingest after a config change).
 */
import type {
  Feedback,
  Actor,
  Approval,
  Assessment,
  AutonomyLevel,
  GuardrailDecision,
  Attribution,
  Channel,
  GateDecision,
  IdempotencyClass,
  IncidentStatus,
  LadderLevel,
  ObservationSet,
  PlannedAction,
  RecoveryPlan,
  Severity,
  Verification,
} from "../core/index.js";
import type { RemediationOutcome } from "../ports/remediation.js";
export type Reading = "part1" | "corrected";

export interface ObservationRepository {
  save(reading: Reading, set: ObservationSet): Promise<void>;
  get(scenarioId: string, reading: Reading): Promise<ObservationSet | null>;
}

export interface IncidentRecord {
  readonly id: string;
  readonly scenarioId: string;
  readonly reading: Reading;
  readonly summary: string;
  readonly status: IncidentStatus;
  readonly severity: Severity;
  readonly detectedAt: string;
  readonly assessment: Assessment;
  /** What the pipeline concluded (processing state). */
  readonly attribution: Attribution | null;
  /** What a human decided about it (decision state), kept apart from processing (§9). */
  readonly decision: AttributionDecision | null;
  readonly plan: StoredPlan | null;
  /** Actions, verifications and closure (R5/R6); null until the first action is requested. */
  readonly execution: ExecutionState | null;
  /** Operator-set autonomy for this incident (R15); absent means the platform default. */
  readonly autonomy?: AutonomySetting | null;
  /** The bounded agent's latest run and its trajectory (R15/R16). */
  readonly agent?: AgentRun | null;
}

/** Who set this incident's autonomy level, when and why (a human checkpoint, R15). */
export interface AutonomySetting {
  readonly level: AutonomyLevel;
  readonly actor: Actor;
  readonly at: string;
  readonly rationale: string;
}

/** One step of the agent's trajectory, enough to replay it (R15). */
export interface AgentStep {
  readonly n: number;
  readonly at: string;
  readonly level: AutonomyLevel;
  /** sha-256 prefix of the context the model saw. */
  readonly inputDigest: string;
  readonly reasoning: string;
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly citedIds: readonly string[];
  /** The model's raw output, kept (truncated) when a guardrail rejected it. */
  readonly raw: string | null;
  readonly result: string;
  readonly guardrails: readonly GuardrailDecision[];
  readonly verdict: "executed" | "rejected" | "held" | "stopped";
  readonly durationMs: number;
  readonly tokens: number;
}

export type AgentRunState = "running" | "waiting_human" | "finished" | "stopped" | "escalated" | "taken_over";

export interface AgentRun {
  readonly id: string;
  readonly startedBy: Actor;
  readonly startedAt: string;
  readonly state: AgentRunState;
  /** Why the run is not running any more (finished, waiting, stopped by a guardrail or a human). */
  readonly reason: string | null;
  readonly endedAt: string | null;
  readonly steps: readonly AgentStep[];
}

/** Platform-wide switches; the kill switch drops every incident to L0 within one agent step. */
export interface AgentControls {
  readonly killSwitch: boolean;
  readonly changedBy: Actor | null;
  readonly changedAt: string | null;
  readonly rationale: string | null;
}

/** R14: append-only operator feedback on advanced analyses. */
export interface FeedbackStore {
  add(feedback: Feedback): Promise<void>;
  list(): Promise<Feedback[]>;
}

export interface ControlStore {
  get(): Promise<AgentControls>;
  set(controls: AgentControls): Promise<void>;
}

export interface ActionRecord {
  readonly id: string;
  readonly planId: string;
  readonly actionId: string;
  readonly level: LadderLevel;
  readonly target: string | null;
  readonly field: string | null;
  readonly desiredValue: string | null;
  readonly idempotencyKey: string;
  readonly channel: Channel;
  readonly idempotencyClass: IdempotencyClass;
  readonly requestedBy: Actor;
  readonly requestedAt: string;
  readonly approval: Approval | null;
  readonly gate: GateDecision;
  readonly status: "queued" | "applied" | "failed";
  readonly outcome: RemediationOutcome | null;
  /** A human's edit of the planned value before approving it (stored as a correction, R15). */
  readonly edit?: {
    readonly field: string | null;
    readonly from: string | null;
    readonly to: string;
    readonly reason: string;
    readonly by: Actor;
    readonly at: string;
  };
}

export interface VerificationRecord extends Verification {
  readonly id: string;
  readonly actionKey: string;
  readonly at: string;
  readonly window: { readonly start: string; readonly end: string };
}

export interface ClosureRecord {
  readonly actor: Actor;
  readonly at: string;
  readonly note: string;
  readonly budget: {
    readonly failed: number;
    readonly allowedInWindow: number;
    readonly fraction: number;
    readonly statement: string;
  };
}

export interface ExecutionState {
  readonly actions: readonly ActionRecord[];
  readonly verifications: readonly VerificationRecord[];
  readonly closure: ClosureRecord | null;
}

/** Work for the worker, written in the same transaction as the incident change (transactional outbox). */
export interface OutboxJob {
  readonly kind: "execute" | "verify" | "agent";
  readonly incidentId: string;
  readonly key: string;
}

export interface Outbox {
  /** Claim the oldest pending job (skipping any another worker holds), run it, and mark it done. */
  processNext(handler: (job: OutboxJob) => Promise<void>): Promise<boolean>;
}

export interface AttributionDecision {
  readonly decision: "confirmed" | "declined" | "corrected";
  readonly actor: Actor;
  readonly at: string;
  readonly note: string;
}

export interface StoredPlan extends Omit<RecoveryPlan, "actions"> {
  readonly id: string;
  readonly createdAt: string;
  readonly actions: readonly (PlannedAction & { readonly id: string })[];
}

export interface IncidentRepository {
  save(incident: IncidentRecord): Promise<void>;
  get(id: string): Promise<IncidentRecord | null>;
  list(): Promise<readonly IncidentRecord[]>;
  findOpen(scenarioId: string, reading: Reading): Promise<IncidentRecord | null>;
  /**
   * Opens `incident` unless one is already open for its scenario and reading; atomic, so concurrent
   * replays open one incident. Returns the incident that is open afterwards.
   */
  openIfNone(incident: IncidentRecord): Promise<{ incident: IncidentRecord; opened: boolean }>;
  /** Save the incident and enqueue jobs atomically. */
  /**
   * Saves the incident and its outbox jobs in one transaction. With `expectedStatus` the row is
   * locked and the save refused (ConcurrentChangeError) if another writer moved it first.
   */
  saveWithJobs(
    incident: IncidentRecord,
    jobs: readonly OutboxJob[],
    expectedStatus?: IncidentStatus,
  ): Promise<void>;
  /** Recompute writes only its own columns, so it never overwrites a decision or an action (#48). */
  updateAssessment(id: string, assessment: Assessment, severity: Severity, summary: string): Promise<void>;
}

export interface IdGenerator {
  next(prefix: string): string;
}

/** Optimistic concurrency: the incident changed between read and write. */
export class ConcurrentChangeError extends Error {
  constructor(
    readonly incidentId: string,
    readonly expected: IncidentStatus,
    readonly current: IncidentStatus | null,
  ) {
    super(`incident ${incidentId} moved from ${expected} to ${current ?? "nothing"} while this request ran`);
    this.name = "ConcurrentChangeError";
  }
}
