/**
 * Incident lifecycle (statement §9) as an explicit transition table (State pattern). Anything not in
 * the table is refused with the current status named, so an invalid move can never be persisted.
 */
import type { IncidentStatus } from "../model/incident.js";

export const TRANSITIONS: Readonly<Record<IncidentStatus, readonly IncidentStatus[]>> = {
  DETECTED: ["ATTRIBUTING"],
  ATTRIBUTING: ["ATTRIBUTED", "NEEDS_REVIEW"],
  ATTRIBUTED: ["PLANNING", "NEEDS_REVIEW"],
  NEEDS_REVIEW: ["ATTRIBUTING"],
  PLANNING: ["AWAITING_APPROVAL", "EXECUTING", "ESCALATED"],
  AWAITING_APPROVAL: ["EXECUTING", "NEEDS_REVIEW"],
  EXECUTING: ["VERIFYING", "ESCALATED"],
  VERIFYING: ["RESOLVED", "PLANNING", "ESCALATED"],
  RESOLVED: ["ATTRIBUTING"], // reopen, preserving the original closure
  ESCALATED: ["PLANNING"], // a human resumes ownership
};

export class InvalidTransitionError extends Error {
  constructor(
    readonly from: IncidentStatus,
    readonly to: IncidentStatus,
  ) {
    super(
      `cannot move from ${from} to ${to}; allowed from ${from}: ${TRANSITIONS[from].join(", ") || "none"}`,
    );
    this.name = "InvalidTransitionError";
  }
}

export const canTransition = (from: IncidentStatus, to: IncidentStatus): boolean =>
  TRANSITIONS[from].includes(to);

/** Validates a path of moves (e.g. DETECTED → ATTRIBUTING → ATTRIBUTED) and returns the final status. */
export function transition(from: IncidentStatus, ...path: readonly IncidentStatus[]): IncidentStatus {
  let current = from;
  for (const next of path) {
    if (!canTransition(current, next)) throw new InvalidTransitionError(current, next);
    current = next;
  }
  return current;
}
