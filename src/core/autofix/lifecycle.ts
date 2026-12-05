/**
 * AutoFix run lifecycle (State pattern): invalid transitions are impossible by construction.
 *
 * DETECTED → TRIAGED → LOCALIZED → PATCHING → VERIFYING → AWAITING_APPROVAL → MERGED → MONITORING → RESOLVED
 *                 ↘ HANDED_OFF (not a code defect)          ↘ SUGGESTED (proof or autonomy stops short)
 *                                                          ↘ MERGED directly at L3
 * MONITORING → REGRESSED → REVERTED;  any non-terminal → ESCALATED;  AWAITING_APPROVAL → REJECTED.
 */
export const AUTOFIX_STATUSES = [
  "DETECTED",
  "TRIAGED",
  "HANDED_OFF",
  "LOCALIZED",
  "PATCHING",
  "VERIFYING",
  "SUGGESTED",
  "AWAITING_APPROVAL",
  "REJECTED",
  "MERGED",
  "MONITORING",
  "RESOLVED",
  "REGRESSED",
  "REVERTED",
  "ESCALATED",
] as const;
export type AutofixStatus = (typeof AUTOFIX_STATUSES)[number];

const NEXT: Readonly<Record<AutofixStatus, readonly AutofixStatus[]>> = {
  DETECTED: ["TRIAGED", "ESCALATED"],
  TRIAGED: ["LOCALIZED", "HANDED_OFF", "ESCALATED"],
  HANDED_OFF: [],
  LOCALIZED: ["PATCHING", "ESCALATED"],
  PATCHING: ["VERIFYING", "SUGGESTED", "ESCALATED"],
  VERIFYING: ["AWAITING_APPROVAL", "MERGED", "SUGGESTED", "ESCALATED"],
  SUGGESTED: ["AWAITING_APPROVAL", "ESCALATED"],
  AWAITING_APPROVAL: ["MERGED", "REJECTED", "ESCALATED"],
  REJECTED: [],
  MERGED: ["MONITORING", "ESCALATED"],
  MONITORING: ["RESOLVED", "REGRESSED"],
  RESOLVED: [],
  REGRESSED: ["REVERTED", "ESCALATED"],
  REVERTED: ["ESCALATED"],
  ESCALATED: [],
};

export const AUTOFIX_EVENT_TYPES = [
  "errors_grouped",
  "triaged",
  "handed_off",
  "injection_flagged",
  "localized",
  "candidates_proposed",
  "policy_checked",
  "baseline_run",
  "candidate_verified",
  "agent_step",
  "agent_reviewed",
  "regression_test_checked",
  "gate_decided",
  "change_request_opened",
  "approved",
  "rejected",
  "merged",
  "monitoring_started",
  "monitor_checked",
  "resolved",
  "regressed",
  "reverted",
  "escalated",
] as const;
export type AutofixEventType = (typeof AUTOFIX_EVENT_TYPES)[number];

export class InvalidAutofixTransitionError extends Error {
  constructor(
    readonly from: AutofixStatus,
    readonly to: AutofixStatus,
  ) {
    super(`autofix run cannot move from ${from} to ${to}`);
  }
}

export function canTransition(from: AutofixStatus, to: AutofixStatus): boolean {
  return NEXT[from].includes(to);
}

export function transition(from: AutofixStatus, to: AutofixStatus): AutofixStatus {
  if (!canTransition(from, to)) throw new InvalidAutofixTransitionError(from, to);
  return to;
}

export function isTerminal(status: AutofixStatus): boolean {
  return NEXT[status].length === 0;
}
