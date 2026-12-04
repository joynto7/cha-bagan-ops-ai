/** Driven: applies remediation (simulated cluster adapter, Git pull-request adapter). Command + Saga (CP3). */
import type { IdempotencyClass, LadderLevel } from "../core/index.js";

export interface RemediationCommand {
  readonly idempotencyKey: string;
  readonly incidentId: string;
  readonly action: LadderLevel;
  readonly target: string; // e.g. "DestinationRule/ledger-service"
  readonly field?: string;
  readonly desiredValue?: string;
  readonly idempotencyClass: IdempotencyClass;
  readonly dryRun: boolean;
}

export interface RemediationOutcome {
  readonly idempotencyKey: string;
  readonly applied: boolean;
  readonly replayed: boolean; // true when the key was seen before: original outcome returned, no second effect
  readonly detail: string;
  readonly before?: unknown;
  readonly after?: unknown;
}

export interface Remediation {
  execute(command: RemediationCommand): Promise<RemediationOutcome>;
  /** Saga compensation: undo a previously applied command. */
  compensate(idempotencyKey: string): Promise<RemediationOutcome>;
}
