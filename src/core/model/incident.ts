/**
 * Incident lifecycle vocabulary (statement §9, Part II §20). Exact status and event names are required.
 * The State pattern implementation (CP2) makes invalid transitions impossible by construction.
 */

export const INCIDENT_STATUSES = [
  "DETECTED",
  "ATTRIBUTING",
  "ATTRIBUTED",
  "NEEDS_REVIEW",
  "PLANNING",
  "AWAITING_APPROVAL",
  "EXECUTING",
  "VERIFYING",
  "RESOLVED",
  "ESCALATED",
] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

export const HISTORY_EVENT_TYPES = [
  "incident_detected",
  "indicator_computed",
  "cause_attributed",
  "cause_declined",
  "severity_changed",
  "plan_proposed",
  "approval_requested",
  "action_executed",
  "action_replayed",
  "action_refused",
  "recovery_verified",
  "incident_resolved",
  "incident_escalated",
] as const;
export type HistoryEventType = (typeof HISTORY_EVENT_TYPES)[number];

export type Severity = "SEV-1" | "SEV-2" | "SEV-3" | "UNATTRIBUTED";

export type AutonomyLevel = "L0" | "L1" | "L2" | "L3";

/** Ordered least → most invasive (R4). */
export const RECOVERY_LADDER = [
  "retry_with_backoff",
  "refresh",
  "circuit_break",
  "fall_back",
  "roll_back",
  "quarantine",
  "escalate",
] as const;
export type LadderLevel = (typeof RECOVERY_LADDER)[number];

export type IdempotencyClass = "idempotent" | "non-idempotent" | "irreversible";

export type ActorRole =
  "on-call-sre" | "platform-engineer" | "service-owner" | "engineering-manager" | "agent" | "system";

export interface Actor {
  readonly id: string;
  readonly role: ActorRole;
}

/** One append-only history event (Event Sourcing source of truth). */
export interface HistoryEvent {
  readonly id: string;
  readonly entityId: string;
  readonly type: HistoryEventType;
  readonly actor: Actor;
  readonly timestamp: string;
  readonly note: string;
  readonly before?: unknown;
  readonly after?: unknown;
}
